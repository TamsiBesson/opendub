// Offscreen audio engine: tab capture -> PCM -> loopback server, plus dub playback.
// Dub playback is deliberately outside the captured tab to prevent audio feedback.
(() => {
  'use strict';
  const Live = self.OpenDubLive;
  let capture = null;
  let realtimeEventChain = Promise.resolve();
  const audios = new Map();

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.target !== 'offscreen' || msg.type !== 'opendubOffscreenCommand') return;
    handle(msg.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true;
  });

  async function handle(msg) {
    if (msg.command === 'start') return startCapture(msg.streamId, msg.settings);
    if (msg.command === 'stop') { stopCapture(); stopAllAudio(); return true; }
    if (msg.command === 'audio') return audioCommand(msg.audio || {});
    throw new Error('Unknown offscreen command.');
  }

  function emitRealtime(session, event) {
    const payload = { event, receivedAt: Date.now(), sessionId: session.id };
    // Wait for each forward to finish so turn/text events retain their original order.
    realtimeEventChain = realtimeEventChain
      .then(() => chrome.runtime.sendMessage({ type: 'offscreenRealtimeEvent', payload }))
      .catch(() => {});
  }

  function emitAudio(id, state, error) {
    chrome.runtime.sendMessage({
      type: 'offscreenAudioEvent',
      payload: { id, state, error }
    }).catch(() => {});
  }

  async function startCapture(streamId, settings) {
    if (!streamId) throw new Error('Chrome returned no tab-capture stream ID.');
    if (!settings || !settings.mistralServerToken) throw new Error('The OpenDub server token is missing.');
    stopCapture();
    stopAllAudio();

    const targetRate = Number(settings.captureSampleRate) || 16000;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });

    const session = {
      id: crypto.randomUUID(),
      settings,
      stream,
      context: null,
      source: null,
      originalGain: null,
      processor: null,
      silentGain: null,
      socket: null,
      ready: false,
      stopping: false,
      captureStartedAt: null
    };
    capture = session;

    try {
      try {
        session.context = new AudioContext({ sampleRate: targetRate });
      } catch (_) {
        session.context = new AudioContext();
      }
      const ctx = session.context;
      await ctx.resume();
      session.source = ctx.createMediaStreamSource(stream);

      // tabCapture normally mutes local tab playback. Reinject only the original audio, ducked.
      session.originalGain = ctx.createGain();
      session.originalGain.gain.value = Math.max(0, Math.min(1, Number(settings.duckVolume) / 100 || 0));
      session.source.connect(session.originalGain);
      session.originalGain.connect(ctx.destination);

      session.processor = ctx.createScriptProcessor(4096, 2, 1);
      session.silentGain = ctx.createGain();
      session.silentGain.gain.value = 0;
      session.source.connect(session.processor);
      session.processor.connect(session.silentGain);
      session.silentGain.connect(ctx.destination);
      session.processor.onaudioprocess = (event) => processAudio(session, event);

      stream.getAudioTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          if (!session.stopping) emitRealtime(session, { type: 'capture_ended' });
        });
      });

      const captureStartedAt = await connectRealtime(session);
      session.captureStartedAt = captureStartedAt;
      return { captureStartedAt, sampleRate: ctx.sampleRate, sessionId: session.id };
    } catch (err) {
      if (capture === session) stopCapture();
      throw err;
    }
  }

  function connectRealtime(session) {
    return new Promise((resolve, reject) => {
      const s = session.settings;
      const url = new URL(s.mistralServerUrl || 'http://127.0.0.1:8787');
      if (url.protocol !== 'http:') {
        reject(new Error('The loopback OpenDub server must use HTTP.'));
        return;
      }
      url.protocol = 'ws:';
      url.pathname = '/api/realtime';
      url.search = '';
      url.hash = '';
      const ws = new WebSocket(url.toString(), ['opendub', s.mistralServerToken]);
      session.socket = ws;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('The Voxtral realtime session took too long to start.'));
        try { ws.close(); } catch (_) {}
      }, 20000);

      const failStart = (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(message));
      };

      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: 'start',
          model: s.realtimeModel,
          sampleRate: Number(s.captureSampleRate) || 16000,
          sourceLang: s.sourceLang,
          targetStreamingDelayMs: Number(s.realtimeDelayMs) || 480,
          contextBias: String(s.glossary || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean).slice(0, 20)
        }));
      };
      ws.onmessage = (message) => {
        let event;
        try { event = JSON.parse(String(message.data)); }
        catch (_) { failStart('The local server returned an unreadable realtime event.'); return; }
        if (event.type === 'ready') {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          session.ready = true;
          session.captureStartedAt = Date.now();
          resolve(session.captureStartedAt);
          return;
        }
        if (event.type === 'error' && !settled) {
          failStart((event.error && event.error.message) || 'The realtime session failed.');
          return;
        }
        if (settled) emitRealtime(session, event);
      };
      ws.onerror = () => {
        if (!settled) failStart('Could not connect to the OpenDub local server. Is it running?');
        else emitRealtime(session, { type: 'error', error: { message: 'The local realtime WebSocket failed.' } });
      };
      ws.onclose = () => {
        session.ready = false;
        if (!settled) failStart('The local realtime WebSocket closed during setup.');
        else if (!session.stopping) emitRealtime(session, { type: 'closed' });
      };
    });
  }

  function processAudio(session, event) {
    if (!session.ready || session.stopping || !session.socket || session.socket.readyState !== WebSocket.OPEN) return;
    if (session.socket.bufferedAmount > 4000000) return; // drop rather than grow an unbounded local queue
    const input = event.inputBuffer;
    const left = input.getChannelData(0);
    const right = input.numberOfChannels > 1 ? input.getChannelData(1) : left;
    const mono = new Float32Array(left.length);
    for (let i = 0; i < left.length; i++) mono[i] = (left[i] + right[i]) / 2;
    const targetRate = Number(session.settings.captureSampleRate) || 16000;
    const resampled = Live.resampleFloat32(mono, session.context.sampleRate, targetRate);
    const pcm = Live.floatToPcm16(resampled);
    session.socket.send(JSON.stringify({ type: 'audio', audio: bytesToBase64(new Uint8Array(pcm)) }));
  }

  function stopCapture() {
    const session = capture;
    if (!session) return;
    capture = null;
    session.stopping = true;
    session.ready = false;
    if (session.processor) session.processor.onaudioprocess = null;
    if (session.socket) {
      try {
        if (session.socket.readyState === WebSocket.OPEN) session.socket.send(JSON.stringify({ type: 'stop' }));
        session.socket.close();
      } catch (_) {}
    }
    try { if (session.processor) session.processor.disconnect(); } catch (_) {}
    try { if (session.source) session.source.disconnect(); } catch (_) {}
    try { if (session.originalGain) session.originalGain.disconnect(); } catch (_) {}
    try { if (session.silentGain) session.silentGain.disconnect(); } catch (_) {}
    session.stream.getTracks().forEach((track) => track.stop());
    if (session.context) session.context.close().catch(() => {});
  }

  async function audioCommand(msg) {
    const id = String(msg.id || '');
    if (!/^opendub-audio-\d+$/.test(id)) throw new Error('Invalid offscreen audio ID.');
    if (msg.command === 'play') {
      stopAudio(id);
      if (!msg.clip || typeof msg.clip.b64 !== 'string' || msg.clip.b64.length > 10000000) {
        throw new Error('Invalid offscreen audio data.');
      }
      const bytes = base64ToBytes(msg.clip.b64);
      const url = URL.createObjectURL(new Blob([bytes], { type: msg.clip.mime || 'audio/mpeg' }));
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.preservesPitch = true;
      audio.playbackRate = clampRate(msg.playbackRate);
      const entry = { audio, url };
      audios.set(id, entry);
      audio.onended = () => { stopAudio(id); emitAudio(id, 'ended'); };
      audio.onerror = () => {
        stopAudio(id);
        emitAudio(id, 'error', 'The offscreen audio element could not play this clip.');
      };
      try {
        await audio.play();
        return { id };
      } catch (err) {
        stopAudio(id);
        emitAudio(id, 'error', String((err && err.message) || err));
        throw err;
      }
    }
    const entry = audios.get(id);
    if (!entry) return { id, state: 'missing' };
    if (msg.command === 'pause') entry.audio.pause();
    else if (msg.command === 'resume') await entry.audio.play();
    else if (msg.command === 'rate') {
      entry.audio.preservesPitch = true;
      entry.audio.playbackRate = clampRate(msg.playbackRate);
    } else if (msg.command === 'stop') stopAudio(id);
    else throw new Error('Unknown offscreen audio command.');
    return { id };
  }

  function stopAudio(id) {
    const entry = audios.get(id);
    if (!entry) return;
    audios.delete(id);
    entry.audio.onended = null;
    entry.audio.onerror = null;
    entry.audio.pause();
    entry.audio.removeAttribute('src');
    URL.revokeObjectURL(entry.url);
  }

  function stopAllAudio() {
    for (const id of Array.from(audios.keys())) stopAudio(id);
  }

  function clampRate(value) {
    return Math.max(0.5, Math.min(3, Number(value) || 1));
  }

  function bytesToBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(out);
  }

  function base64ToBytes(b64) {
    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
})();
