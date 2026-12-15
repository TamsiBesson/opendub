// Content script (isolated world): button on the player, and the dubbing pipeline:
// captions → progressive translation → voice clips prepared ahead → playback in sync with the video.
(() => {
  'use strict';
  if (window.__opendubContent) return;
  window.__opendubContent = true;

  const C = self.OpenDubCaptions;
  const Scheduler = self.OpenDubScheduler;
  const DEFAULTS = self.OPENDUB_DEFAULTS;
  const LANGS = self.OPENDUB_LANGS;
  const SVG = 'http://www.w3.org/2000/svg';

  const state = {
    phase: 'idle',        // idle | preparing | on
    session: 0,           // incremented on every start/stop: stale async work checks it and exits
    videoId: null,
    video: null,
    segments: [],
    scheduler: null,
    clips: new Map(),     // id → {url, duration}
    pending: new Set(),   // ids being synthesized
    failed: new Map(),    // id → failure count
    ttsFailStreak: 0,
    translating: false,
    progress: 1,          // translated share, 0..1
    autoPaused: false,    // we paused the video while the next sentence gets ready
    savedVolume: null,
    targetLang: DEFAULTS.targetLang
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const getPlayer = () => document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  const adShowing = () => { const p = getPlayer(); return !!p && p.classList.contains('ad-showing'); };

  class SettingsError extends Error {}

  // ---------- Bridge with hook.js (page world) ----------
  const replyWaiters = new Map();
  const capWaiters = [];
  const capturedByLang = new Map();

  function rememberCaptions(url, text) {
    try {
      const u = new URL(url, location.href);
      if (u.searchParams.get('tlang')) return; // auto-translated track: not the source text
      capturedByLang.set(u.searchParams.get('v') + '|' + (u.searchParams.get('lang') || '?'), text);
    } catch (_) {}
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.source !== 'opendub-hook') return;
    if (d.type === 'reply') {
      const w = replyWaiters.get(d.id);
      if (w) { replyWaiters.delete(d.id); w(d.payload); }
    } else if (d.type === 'captions' && d.text && d.text.trim()) {
      rememberCaptions(d.url, d.text);
      for (const w of capWaiters.slice()) w(d.url, d.text);
    }
  });

  function hook(cmd, args, timeout) {
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2);
      const to = setTimeout(() => {
        replyWaiters.delete(id);
        reject(new Error('The video player is not responding. Reload the page and try again.'));
      }, timeout || 3000);
      replyWaiters.set(id, (p) => {
        clearTimeout(to);
        if (p && p.error) reject(new Error(p.error)); else resolve(p);
      });
      window.postMessage(Object.assign({ source: 'opendub-content', id, cmd }, args || {}), location.origin);
    });
  }

  // ---------- Bridge with the service worker ----------
  const bg = (type, payload) =>
    new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ type, payload }, (res) => {
          const err = chrome.runtime.lastError;
          if (err) return reject(new Error(err.message));
          if (!res) return reject(new Error('No response from the extension. Reload the page.'));
          if (res.ok) resolve(res.data); else reject(new Error(res.error));
        });
      } catch (_) {
        reject(new Error('OpenDub was updated or reloaded. Reload this page.'));
      }
    });

  // ---------- UI on the player ----------
  let ui = null;

  function svgIcon(paths) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }
  const ICON_WAVE = ['M4 10v4', 'M8 7v10', 'M12 4v16', 'M16 7v10', 'M20 10v4'];
  const ICON_GEAR = ['M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
    'M19.4 13a7.5 7.5 0 0 0 0-2l2-1.5-2-3.5-2.4 1a7.5 7.5 0 0 0-1.7-1L15 3.5h-4l-.3 2.5a7.5 7.5 0 0 0-1.7 1l-2.4-1-2 3.5 2 1.5a7.5 7.5 0 0 0 0 2l-2 1.5 2 3.5 2.4-1a7.5 7.5 0 0 0 1.7 1l.3 2.5h4l.3-2.5a7.5 7.5 0 0 0 1.7-1l2.4 1 2-3.5z'];

  function showsVideo() {
    if (location.pathname.startsWith('/embed/')) return true;
    return location.pathname === '/watch' || location.pathname.startsWith('/live/');
  }

  function ensureUi() {
    const player = getPlayer();
    if (!player || !showsVideo()) return;
    if (ui && player.contains(ui.root)) return;

    const root = document.createElement('div');
    root.className = 'opendub-root';
    const row = document.createElement('div');
    row.className = 'opendub-row';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opendub-btn';
    const spinner = document.createElement('span');
    spinner.className = 'opendub-spinner';
    const label = document.createElement('span');
    label.className = 'opendub-label';
    btn.append(svgIcon(ICON_WAVE), spinner, label);

    const gear = document.createElement('button');
    gear.type = 'button';
    gear.className = 'opendub-gear';
    gear.title = 'OpenDub settings';
    gear.setAttribute('aria-label', 'OpenDub settings');
    gear.appendChild(svgIcon(ICON_GEAR));

    const status = document.createElement('div');
    status.className = 'opendub-status';
    status.setAttribute('role', 'status');
    const text = document.createElement('span');
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'opendub-link';
    action.textContent = 'Open settings';
    const bar = document.createElement('div');
    bar.className = 'opendub-bar';
    const fill = document.createElement('i');
    bar.appendChild(fill);
    status.append(text, action, bar);

    row.append(btn, gear);
    root.append(row, status);
    player.appendChild(root);

    // keep clicks and keys away from the player underneath
    for (const ev of ['mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup']) {
      root.addEventListener(ev, (e) => e.stopPropagation());
    }
    btn.addEventListener('click', onMainClick);
    const openSettings = () => bg('openOptions').catch(() => {});
    gear.addEventListener('click', openSettings);
    action.addEventListener('click', openSettings);

    ui = { root, btn, label, status, text, action, bar, fill };
    render();
  }

  function render() {
    if (!ui) return;
    const lang = LANGS[state.targetLang] || state.targetLang;
    ui.root.dataset.phase = state.phase;
    ui.label.textContent =
      state.phase === 'idle' ? `Dub in ${lang}` :
      state.phase === 'preparing' ? 'Preparing… (cancel)' : 'Stop dubbing';
    ui.btn.title = state.phase === 'idle' ? `Dub this video in ${lang} with OpenDub` : 'Stop OpenDub';
    const showBar = state.phase !== 'idle' && state.translating;
    ui.bar.style.display = showBar ? '' : 'none';
    ui.fill.style.width = Math.round(state.progress * 100) + '%';
  }

  let statusTimer = null;
  function setStatus(msg, o) {
    if (!ui) return;
    o = o || {};
    clearTimeout(statusTimer);
    ui.text.textContent = msg || '';
    ui.status.classList.toggle('show', !!msg);
    ui.status.classList.toggle('error', !!o.error);
    ui.action.style.display = o.settings ? '' : 'none';
    ui.root.classList.toggle('has-status', !!msg);
    if (msg && o.hideAfter) {
      statusTimer = setTimeout(() => {
        ui.status.classList.remove('show');
        ui.root.classList.remove('has-status');
      }, o.hideAfter);
    }
  }

  function onMainClick() {
    if (state.phase !== 'idle') return stop('Dubbing stopped');
    start().catch((err) => fail(err));
  }

  function fail(err) {
    stop();
    const settings = err instanceof SettingsError || /API key|settings/i.test(err.message);
    setStatus(err.message, { error: true, settings, hideAfter: 20000 });
  }

  function currentVideoId() {
    const m = location.pathname.match(/^\/(?:embed|live)\/([\w-]{6,})/);
    if (m) return m[1];
    return new URLSearchParams(location.search).get('v');
  }

  chrome.storage.local.get({ targetLang: DEFAULTS.targetLang }, (s) => { state.targetLang = s.targetLang; render(); });
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.targetLang) { state.targetLang = ch.targetLang.newValue; render(); }
  });

  setInterval(() => {
    ensureUi();
    // in-app navigation: stop if the video changes
    const id = currentVideoId();
    if (state.phase !== 'idle' && state.videoId && id && id !== state.videoId) stop('New video: dubbing stopped');
  }, 1000);

  // captions the player loaded before this script started
  hook('getCaptured').then((r) => { for (const it of (r && r.items) || []) rememberCaptions(it.url, it.text); }).catch(() => {});

  // ---------- Pipeline ----------
  async function loadSettings() {
    const s = await chrome.storage.local.get(DEFAULTS);
    const missing = [];
    if (s.translateProvider === 'anthropic' && !s.anthropicKey) missing.push('an Anthropic API key');
    if (s.translateProvider === 'openai' && (!s.openaiKey || !s.openaiModel)) missing.push('an API key and a model for translation');
    if (s.translateProvider === 'gemini' && (!s.geminiKey || !s.geminiModel)) missing.push('a Gemini API key and model');
    if (s.ttsProvider === 'openai' && !s.openaiKey) missing.push('an OpenAI API key for the voice');
    if (s.ttsProvider === 'elevenlabs' && (!s.elevenKey || !s.elevenVoiceId)) missing.push('an ElevenLabs API key and voice ID');
    if (missing.length) throw new SettingsError('Almost there: add ' + missing.join(' and ') + '.');
    return s;
  }

  function pickTrack(tracks, src) {
    const lang = (t) => (t.languageCode || '').toLowerCase();
    const manual = tracks.filter((t) => t.kind !== 'asr');
    return manual.find((t) => lang(t).startsWith(src)) ||
           tracks.find((t) => lang(t).startsWith(src)) ||
           manual[0] || tracks[0] || null;
  }

  function captureCaptions(track, videoId) {
    const cached = capturedByLang.get(videoId + '|' + track.languageCode);
    if (cached) return Promise.resolve(cached);
    return new Promise((resolve, reject) => {
      const waiter = (url, text) => {
        try {
          const u = new URL(url, location.href);
          if (u.searchParams.get('tlang')) return;
          const lang = u.searchParams.get('lang');
          if (lang && track.languageCode && lang !== track.languageCode) return;
          cleanup();
          resolve(text);
        } catch (_) {}
      };
      const to = setTimeout(() => {
        cleanup();
        reject(new Error('Could not load the captions of this video. Start the video, then try again.'));
      }, 12000);
      function cleanup() {
        clearTimeout(to);
        const i = capWaiters.indexOf(waiter);
        if (i >= 0) capWaiters.splice(i, 1);
      }
      capWaiters.push(waiter);
      hook('enableCaptions', { track }).catch((e) => { cleanup(); reject(e); });
    }).finally(() => { hook('disableCaptions').catch(() => {}); });
  }

  // Translates in the background, starting from where the viewer is, so playback can begin early.
  function startTranslation(segs, settings, alive, cacheKey) {
    const CHUNK = 30;
    const chunks = [];
    for (let i = 0; i < segs.length; i += CHUNK) chunks.push({ from: i, to: Math.min(i + CHUNK, segs.length), status: 'todo', tries: 0 });
    state.translating = true;
    state.progress = 0;
    let done = 0;

    const pickNext = () => {
      const idx = state.scheduler ? state.scheduler.indexAt(state.video.currentTime) : 0;
      return chunks.find((c) => c.status === 'todo' && c.to > idx) || chunks.find((c) => c.status === 'todo');
    };

    const run = async (c) => {
      const part = segs.slice(c.from, c.to);
      const ask = async (list) => {
        const context = segs.slice(Math.max(0, list[0].id - 4), list[0].id).map((s) => s.text);
        const res = await bg('translate', { settings, items: list.map((s) => ({ id: s.id, text: s.text })), context });
        for (const s of list) if (res[s.id] != null) s.tr = res[s.id];
      };
      await ask(part);
      const missing = part.filter((s) => s.tr == null);
      if (missing.length) { try { await ask(missing); } catch (_) {} }
      for (const s of part) if (s.tr == null) s.tr = s.text; // last resort: original text
    };

    const worker = async () => {
      while (alive()) {
        const c = pickNext();
        if (!c) return;
        c.status = 'run';
        try {
          await run(c);
          c.status = 'done';
          done += c.to - c.from;
          state.progress = done / segs.length;
          render();
        } catch (err) {
          if (!alive()) return;
          if (++c.tries >= 2) { fail(new Error('Translation failed. ' + err.message)); return; }
          c.status = 'todo';
          await sleep(1500);
        }
      }
    };

    Promise.all([worker(), worker()]).then(() => {
      if (!alive() || chunks.some((c) => c.status !== 'done')) return;
      state.translating = false;
      render();
      if (state.phase === 'on' && !state.autoPaused) setStatus('Dubbing on', { hideAfter: 3000 });
      bg('cacheSet', { key: cacheKey, value: segs }).catch(() => {});
    });
  }

  function hash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function b64ToBlob(b64, mime) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  const getDuration = (url) =>
    new Promise((res) => {
      const a = new Audio();
      a.preload = 'metadata';
      a.onloadedmetadata = () => res(isFinite(a.duration) ? a.duration : 3);
      a.onerror = () => res(3);
      a.src = url;
    });

  async function fetchClip(seg, settings, alive) {
    state.pending.add(seg.id);
    try {
      const voice = settings.ttsProvider === 'openai'
        ? `${settings.openaiTtsBase}:${settings.openaiTtsModel}:${settings.openaiVoice}:${hash(settings.ttsInstructions || '')}`
        : `${settings.elevenModel}:${settings.elevenVoiceId}`;
      const cacheKey = `au|${settings.ttsProvider}|${voice}|${hash(seg.tr)}|${seg.tr.length}`;
      const r = await bg('tts', { settings, text: seg.tr, cacheKey });
      if (!alive()) return;
      const url = URL.createObjectURL(b64ToBlob(r.b64, r.mime));
      const duration = await getDuration(url);
      if (!alive()) { URL.revokeObjectURL(url); return; }
      state.clips.set(seg.id, { url, duration });
      state.ttsFailStreak = 0;
    } catch (err) {
      if (!alive()) return;
      state.failed.set(seg.id, (state.failed.get(seg.id) || 0) + 1);
      if (++state.ttsFailStreak >= 3) fail(new Error('The voice could not be generated. ' + err.message));
    } finally {
      state.pending.delete(seg.id);
    }
  }

  function announceOn() {
    state.phase = 'on';
    render();
    if (state.translating) setStatus('Dubbing on. Translating the rest of the video…');
    else setStatus('Dubbing on', { hideAfter: 3000 });
  }

  // Prepares the next clips and, like a video player buffering, briefly pauses the video
  // when the next sentence is not ready yet.
  async function mainLoop(settings, alive) {
    const video = state.video;
    while (alive()) {
      if (!adShowing()) {
        const sch = state.scheduler;
        const idx = sch.indexAt(video.currentTime);
        const wanted = state.segments
          .slice(idx, idx + settings.prefetch)
          .filter((s) => s.tr != null && !state.clips.has(s.id) && !state.pending.has(s.id) && (state.failed.get(s.id) || 0) < 2);
        for (const s of wanted) {
          if (state.pending.size >= 3) break;
          fetchClip(s, settings, alive);
        }
        for (const [id, clip] of state.clips) {
          if (id < idx - 30) { URL.revokeObjectURL(clip.url); state.clips.delete(id); }
        }

        const nxt = state.segments[sch.next];
        const waiting = !!nxt && nxt.start - video.currentTime <= 0.4 &&
          !state.clips.has(nxt.id) && (state.failed.get(nxt.id) || 0) < 2;
        if (waiting && !video.paused && !state.autoPaused) {
          state.autoPaused = true;
          video.pause();
          setStatus(nxt.tr == null ? 'Translating…' : 'Preparing the voice…');
        } else if (!waiting && state.autoPaused) {
          state.autoPaused = false;
          video.play().catch(() => {});
          announceOn();
        } else if (!waiting && state.phase === 'preparing' &&
                   (!nxt || state.clips.has(nxt.id) || (state.failed.get(nxt.id) || 0) >= 2)) {
          announceOn();
        }
      }
      await sleep(250);
    }
  }

  async function start() {
    const my = ++state.session;
    const alive = () => state.session === my;
    state.phase = 'preparing';
    state.ttsFailStreak = 0;
    render();
    setStatus('Getting ready…');

    const settings = await loadSettings();
    const video = document.querySelector('#movie_player video, .html5-video-player video') || document.querySelector('video');
    if (!video) throw new Error('No video found on this page.');
    state.video = video;

    while (alive() && adShowing()) {
      setStatus('Waiting for the ad to finish…');
      await sleep(500);
    }
    if (!alive()) return;
    setStatus('Reading the captions…');

    // Caption tracks are only known once the video has started loading.
    let info = await hook('info');
    if (!(info.tracks && info.tracks.length)) {
      await hook('play').catch(() => {});
      for (let i = 0; i < 25 && alive(); i++) {
        await sleep(400);
        info = await hook('info');
        if (info.tracks && info.tracks.length) break;
      }
    }
    if (!alive()) return;
    const videoId = info.videoId || currentVideoId();
    state.videoId = videoId;

    const model = { anthropic: settings.anthropicModel, openai: settings.openaiModel, gemini: settings.geminiModel }[settings.translateProvider];
    const cacheKey = `tr|v2|${videoId}|${settings.targetLang}|${settings.translateProvider}|${model}|${hash(settings.glossary)}`;
    let segments = await bg('cacheGet', { key: cacheKey });
    let needTranslation = false;

    if (!segments) {
      const track = pickTrack(info.tracks || [], String(settings.sourceLang || 'en').toLowerCase());
      if (!track) throw new Error('This video has no captions, not even automatic ones. OpenDub needs captions to dub a video.');
      const text = await captureCaptions(track, videoId);
      if (!alive()) return;
      segments = C.segment(C.parseTimedText(text));
      if (!segments.length) throw new Error('The captions of this video are empty.');
      needTranslation = true;
    }
    if (!alive()) return;
    state.segments = segments;
    state.translating = false;
    state.progress = 1;

    try {
      state.savedVolume = await hook('getVolume');
      await hook('setVolume', { volume: Number(settings.duckVolume) });
    } catch (_) {}

    state.scheduler = new Scheduler({
      video,
      segments,
      getClip: (id) => state.clips.get(id) || null,
      maxSpeedup: Number(settings.maxSpeedup) || 1.3,
      isBlocked: adShowing
    });
    state.scheduler.start();
    if (needTranslation) startTranslation(segments, settings, alive, cacheKey);
    render();
    setStatus(needTranslation ? 'Translating…' : 'Preparing the voice…');
    if (video.paused) video.play().catch(() => {});
    mainLoop(settings, alive);
  }

  function restoreVolume() {
    if (!state.savedVolume) return;
    hook('setVolume', { volume: state.savedVolume.volume, mute: state.savedVolume.muted }).catch(() => {});
    state.savedVolume = null;
  }
  // The player remembers its volume across pages: never leave it turned down.
  window.addEventListener('pagehide', restoreVolume);

  function stop(msg) {
    state.session++;
    state.phase = 'idle';
    if (state.scheduler) state.scheduler.stop();
    state.scheduler = null;
    restoreVolume();
    if (state.autoPaused && state.video) state.video.play().catch(() => {});
    state.autoPaused = false;
    state.translating = false;
    for (const clip of state.clips.values()) URL.revokeObjectURL(clip.url);
    state.clips.clear();
    state.pending.clear();
    state.failed.clear();
    render();
    setStatus(msg || '', { hideAfter: 3000 });
  }
})();
