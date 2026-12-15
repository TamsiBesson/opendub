// Runs in the YouTube page's own world (MAIN world), at the very start of page load.
// Role 1: capture the caption responses that the YouTube player downloads itself
//         (those requests carry the tokens YouTube requires, so we never forge them).
// Role 2: expose a few YouTube player commands to the content script (tracks, volume…).
(() => {
  'use strict';
  if (window.__opendubHooked) return;
  window.__opendubHooked = true;

  const ORIGIN = window.location.origin;
  const isCaptionUrl = (u) => typeof u === 'string' && u.includes('/api/timedtext');
  const post = (msg) => window.postMessage(Object.assign({ source: 'opendub-hook' }, msg), ORIGIN);

  // --- fetch interception ---
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      if (isCaptionUrl(url)) {
        p.then((res) => res.clone().text())
          .then((text) => post({ type: 'captions', url, text }))
          .catch(() => {});
      }
    } catch (_) { /* never break the page */ }
    return p;
  };

  // --- XHR interception ---
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__opendubUrl = String(url);
    return origOpen.apply(this, arguments);
  };
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    if (isCaptionUrl(this.__opendubUrl)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') {
            post({ type: 'captions', url: this.__opendubUrl, text: this.responseText });
          }
        } catch (_) {}
      });
    }
    return origSend.apply(this, arguments);
  };

  // --- Player commands ---
  const getPlayer = () =>
    document.querySelector('#movie_player') || document.querySelector('.html5-video-player');

  const reply = (id, payload) => post({ type: 'reply', id, payload });

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.source !== 'opendub-content') return;
    const p = getPlayer();
    if (!p) return reply(d.id, { error: 'YouTube player not found' });
    try {
      switch (d.cmd) {
        case 'info': {
          let tracks = [];
          try {
            if (p.loadModule) p.loadModule('captions');
            tracks = p.getOption('captions', 'tracklist', { includeAsr: true }) ||
                     p.getOption('captions', 'tracklist') || [];
          } catch (_) {}
          const vd = p.getVideoData ? p.getVideoData() : {};
          return reply(d.id, { videoId: vd.video_id, title: vd.title, tracks });
        }
        case 'enableCaptions':
          p.loadModule('captions');
          p.setOption('captions', 'track', d.track);
          return reply(d.id, { ok: true });
        case 'disableCaptions':
          p.setOption('captions', 'track', {});
          return reply(d.id, { ok: true });
        case 'getVolume':
          return reply(d.id, { volume: p.getVolume(), muted: p.isMuted() });
        case 'setVolume':
          if (typeof d.volume === 'number') p.setVolume(d.volume);
          if (d.mute === true) p.mute();
          if (d.mute === false) p.unMute();
          return reply(d.id, { ok: true });
        default:
          return reply(d.id, { error: 'Unknown command: ' + d.cmd });
      }
    } catch (err) {
      return reply(d.id, { error: String(err && err.message || err) });
    }
  });
})();
