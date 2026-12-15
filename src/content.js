// Content script (monde isolé) : bouton sur le lecteur, pipeline sous-titres → traduction → voix,
// préchargement des clips et lecture synchronisée.
(() => {
  'use strict';
  if (window.__opendubContent) return;
  window.__opendubContent = true;

  const C = self.OpenDubCaptions;
  const Scheduler = self.OpenDubScheduler;
  const DEFAULTS = self.OPENDUB_DEFAULTS;

  const state = {
    running: false,
    videoId: null,
    segments: [],
    scheduler: null,
    clips: new Map(),     // id → {url, duration}
    pending: new Set(),   // ids en cours de synthèse
    failed: new Map(),    // id → nombre d'échecs
    savedVolume: null,
    skipped: 0
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- Pont avec hook.js (monde de la page) ----------
  const replyWaiters = new Map();
  const capWaiters = [];
  const capturedByLang = new Map();

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.source !== 'opendub-hook') return;
    if (d.type === 'reply') {
      const w = replyWaiters.get(d.id);
      if (w) { replyWaiters.delete(d.id); w(d.payload); }
    } else if (d.type === 'captions' && d.text && d.text.trim()) {
      try {
        const u = new URL(d.url, location.href);
        if (!u.searchParams.get('tlang')) capturedByLang.set(u.searchParams.get('lang') || '?', d.text);
      } catch (_) {}
      for (const w of capWaiters.slice()) w(d.url, d.text);
    }
  });

  function hook(cmd, args, timeout) {
    return new Promise((resolve, reject) => {
      const id = Math.random().toString(36).slice(2);
      const to = setTimeout(() => {
        replyWaiters.delete(id);
        reject(new Error('Le lecteur YouTube ne répond pas (' + cmd + ')'));
      }, timeout || 3000);
      replyWaiters.set(id, (p) => {
        clearTimeout(to);
        if (p && p.error) reject(new Error(p.error)); else resolve(p);
      });
      window.postMessage(Object.assign({ source: 'opendub-content', id, cmd }, args || {}), location.origin);
    });
  }

  // ---------- Pont avec le service worker ----------
  const bg = (type, payload) =>
    new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, payload }, (res) => {
        const err = chrome.runtime.lastError;
        if (err) return reject(new Error(err.message));
        if (!res) return reject(new Error('Pas de réponse du service worker'));
        if (res.ok) resolve(res.data); else reject(new Error(res.error));
      });
    });

  // ---------- Interface sur le lecteur ----------
  let ui = null;

  function ensureButton() {
    const player = document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
    if (!player) return;
    if (ui && player.contains(ui.root)) return;
    const root = document.createElement('div');
    root.className = 'opendub-root';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'opendub-btn';
    const status = document.createElement('div');
    status.className = 'opendub-status';
    root.append(btn, status);
    player.appendChild(root);
    for (const ev of ['mousedown', 'mouseup', 'dblclick', 'keydown']) root.addEventListener(ev, (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (state.running) stop('Doublage arrêté');
      else start().catch((err) => { stop(); setStatus('❌ ' + err.message, 12000); });
    });
    ui = { root, btn, status };
    setButton();
  }

  function setButton() {
    if (!ui) return;
    ui.btn.textContent = state.running ? '⏹ Arrêter le doublage' : '🔊 Doubler la vidéo';
    ui.btn.classList.toggle('on', state.running);
  }

  let statusTimer = null;
  function setStatus(msg, hideAfterMs) {
    if (!ui) return;
    clearTimeout(statusTimer);
    ui.status.textContent = msg || '';
    ui.status.classList.toggle('show', !!msg);
    if (msg && hideAfterMs) statusTimer = setTimeout(() => ui.status.classList.remove('show'), hideAfterMs);
  }

  function currentVideoId() {
    const m = location.pathname.match(/^\/embed\/([\w-]{6,})/);
    if (m) return m[1];
    return new URLSearchParams(location.search).get('v');
  }

  setInterval(() => {
    ensureButton();
    // navigation interne YouTube : on arrête si la vidéo change
    if (state.running && state.videoId && currentVideoId() && currentVideoId() !== state.videoId) stop('Nouvelle vidéo : doublage arrêté');
  }, 1000);

  // ---------- Pipeline ----------
  async function loadSettings() {
    const s = await chrome.storage.local.get(DEFAULTS);
    const missing = [];
    if (s.translateProvider === 'anthropic' && !s.anthropicKey) missing.push('clé Anthropic');
    if (s.translateProvider === 'openai' && (!s.openaiKey || !s.openaiModel)) missing.push('clé et modèle OpenAI (traduction)');
    if (s.translateProvider === 'gemini' && (!s.geminiKey || !s.geminiModel)) missing.push('clé et modèle Gemini');
    if (s.ttsProvider === 'openai' && !s.openaiKey) missing.push('clé OpenAI (voix)');
    if (s.ttsProvider === 'elevenlabs' && (!s.elevenKey || !s.elevenVoiceId)) missing.push('clé et voix ElevenLabs');
    if (missing.length) {
      bg('openOptions').catch(() => {});
      throw new Error('Réglages incomplets : ' + missing.join(', ') + '. La page des réglages vient de s’ouvrir.');
    }
    return s;
  }

  function pickTrack(tracks, src) {
    const lang = (t) => (t.languageCode || '').toLowerCase();
    const manual = tracks.filter((t) => t.kind !== 'asr');
    return manual.find((t) => lang(t).startsWith(src)) ||
           tracks.find((t) => lang(t).startsWith(src)) ||
           manual[0] || tracks[0] || null;
  }

  function captureCaptions(track) {
    const cached = capturedByLang.get(track.languageCode);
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
        reject(new Error("Impossible de récupérer les sous-titres : le lecteur n'a pas chargé la piste."));
      }, 10000);
      function cleanup() {
        clearTimeout(to);
        const i = capWaiters.indexOf(waiter);
        if (i >= 0) capWaiters.splice(i, 1);
      }
      capWaiters.push(waiter);
      hook('enableCaptions', { track }).catch((e) => { cleanup(); reject(e); });
    }).finally(() => { hook('disableCaptions').catch(() => {}); });
  }

  async function pool(items, n, fn) {
    let i = 0;
    const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length && state.running) {
        const k = i++;
        await fn(items[k], k);
      }
    });
    await Promise.all(workers);
  }

  async function translateAll(segs, settings) {
    const CHUNK = 40;
    const chunks = [];
    for (let i = 0; i < segs.length; i += CHUNK) chunks.push(segs.slice(i, i + CHUNK));
    let done = 0;
    const run = async (chunk) => {
      const first = chunk[0].id;
      const context = segs.slice(Math.max(0, first - 4), first).map((s) => s.text);
      const res = await bg('translate', { settings, items: chunk.map((s) => ({ id: s.id, text: s.text })), context });
      for (const s of chunk) if (res[s.id] != null) s.tr = res[s.id];
    };
    await pool(chunks, 2, async (chunk) => {
      await run(chunk);
      const missing = chunk.filter((s) => s.tr == null);
      if (missing.length) { try { await run(missing); } catch (_) {} }
      for (const s of chunk) if (s.tr == null) s.tr = s.text; // dernier recours : texte original
      done += chunk.length;
      setStatus(`Traduction… ${done}/${segs.length} phrases`);
    });
    if (!state.running) throw new Error('Arrêté');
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

  async function fetchClip(seg, settings) {
    state.pending.add(seg.id);
    try {
      const voice = settings.ttsProvider === 'openai'
        ? `${settings.openaiTtsModel}:${settings.openaiVoice}:${hash(settings.ttsInstructions || '')}`
        : `${settings.elevenModel}:${settings.elevenVoiceId}`;
      const cacheKey = `au|${settings.ttsProvider}|${voice}|${hash(seg.tr)}|${seg.tr.length}`;
      const r = await bg('tts', { settings, text: seg.tr, cacheKey });
      if (!state.running) return;
      const url = URL.createObjectURL(b64ToBlob(r.b64, r.mime));
      state.clips.set(seg.id, { url, duration: await getDuration(url) });
    } catch (err) {
      state.failed.set(seg.id, (state.failed.get(seg.id) || 0) + 1);
      setStatus('⚠️ Voix : ' + err.message, 8000);
    } finally {
      state.pending.delete(seg.id);
    }
  }

  async function prefetchLoop(video, settings, videoId) {
    while (state.running && state.videoId === videoId) {
      const idx = state.scheduler.indexAt(video.currentTime);
      const wanted = state.segments
        .slice(idx, idx + settings.prefetch)
        .filter((s) => !state.clips.has(s.id) && !state.pending.has(s.id) && (state.failed.get(s.id) || 0) < 2);
      for (const s of wanted) {
        if (state.pending.size >= 3) break;
        fetchClip(s, settings);
      }
      // libère la mémoire des clips loin derrière
      for (const [id, clip] of state.clips) {
        if (id < idx - 30) { URL.revokeObjectURL(clip.url); state.clips.delete(id); }
      }
      await sleep(300);
    }
  }

  async function start() {
    state.running = true;
    state.skipped = 0;
    setButton();
    const settings = await loadSettings();

    setStatus('Connexion au lecteur…');
    let info = null;
    for (let i = 0; i < 8; i++) {
      info = await hook('info');
      if (info.tracks && info.tracks.length) break;
      await sleep(400);
    }
    const videoId = info.videoId || currentVideoId();
    const video = document.querySelector('#movie_player video, .html5-video-player video') || document.querySelector('video');
    if (!video) throw new Error('Élément vidéo introuvable');
    state.videoId = videoId;

    const model = { anthropic: settings.anthropicModel, openai: settings.openaiModel, gemini: settings.geminiModel }[settings.translateProvider];
    const key = `tr|v1|${videoId}|${settings.targetLang}|${settings.translateProvider}|${model}|${hash(settings.glossary)}`;
    let segments = await bg('cacheGet', { key });

    if (!segments) {
      const track = pickTrack(info.tracks || [], settings.sourceLang);
      if (!track) throw new Error('Cette vidéo n’a aucun sous-titre (même automatique) : OpenDub en a besoin.');
      setStatus('Récupération des sous-titres…');
      const text = await captureCaptions(track);
      const segs = C.segment(C.parseTimedText(text));
      if (!segs.length) throw new Error('Sous-titres vides');
      setStatus(`Traduction… 0/${segs.length} phrases`);
      await translateAll(segs, settings);
      segments = segs;
      bg('cacheSet', { key, value: segments }).catch(() => {});
    }
    if (!state.running) return;
    state.segments = segments;

    try {
      state.savedVolume = await hook('getVolume');
      await hook('setVolume', { volume: Number(settings.duckVolume) });
    } catch (_) {}

    state.scheduler = new Scheduler({
      video,
      segments,
      getClip: (id) => state.clips.get(id) || null,
      maxSpeedup: Number(settings.maxSpeedup) || 1.3,
      onEvent: (kind) => { if (kind === 'skip') state.skipped++; }
    });
    state.scheduler.start();
    prefetchLoop(video, settings, videoId);
    setStatus(`✅ Doublage actif (${segments.length} phrases)`, 5000);
    if (video.paused) video.play().catch(() => {});
  }

  function stop(msg) {
    state.running = false;
    if (state.scheduler) state.scheduler.stop();
    state.scheduler = null;
    if (state.savedVolume) {
      hook('setVolume', { volume: state.savedVolume.volume, mute: state.savedVolume.muted }).catch(() => {});
      state.savedVolume = null;
    }
    for (const clip of state.clips.values()) URL.revokeObjectURL(clip.url);
    state.clips.clear();
    state.pending.clear();
    state.failed.clear();
    setButton();
    setStatus(msg || '', 4000);
  }
})();
