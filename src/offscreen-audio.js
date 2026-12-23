// Facade used by DubScheduler in the captured page. Actual playback lives in offscreen.js,
// so the dubbed voice is not captured again by tabCapture.
(function (root) {
  'use strict';
  const registry = new Map();
  let nextId = 1;

  class OffscreenAudio {
    constructor(clip, send) {
      if (!clip || typeof clip.b64 !== 'string') throw new Error('Offscreen playback needs base64 audio.');
      this.id = `opendub-audio-${nextId++}`;
      this.clip = clip;
      this.send = send;
      this.active = false;
      this.onended = null;
      this.onerror = null;
      this.preservesPitch = true;
      this._rate = 1;
      registry.set(this.id, this);
    }

    get playbackRate() { return this._rate; }
    set playbackRate(value) {
      this._rate = Number(value) || 1;
      if (this.active) {
        this._command('rate', { playbackRate: this._rate }).catch(() => {});
      }
    }

    play() {
      if (this.active) return this._command('resume');
      this.active = true;
      return this._command('play', {
        clip: { b64: this.clip.b64, mime: this.clip.mime || 'audio/mpeg' },
        playbackRate: this._rate
      }).catch((err) => {
        this.active = false;
        registry.delete(this.id);
        throw err;
      });
    }

    pause() {
      if (!this.active) return Promise.resolve();
      return this._command('pause').catch(() => {});
    }

    removeAttribute() {
      if (!this.active && !registry.has(this.id)) return;
      this.active = false;
      registry.delete(this.id);
      this._command('stop').catch(() => {});
    }

    _command(command, extra) {
      return this.send('offscreenAudioCommand', Object.assign({
        id: this.id,
        command
      }, extra || {}));
    }

    _event(payload) {
      if (!registry.has(this.id)) return;
      if (payload.state === 'ended') {
        this.active = false;
        registry.delete(this.id);
        if (typeof this.onended === 'function') this.onended();
      } else if (payload.state === 'error') {
        this.active = false;
        registry.delete(this.id);
        if (typeof this.onerror === 'function') this.onerror(new Error(payload.error || 'Offscreen audio failed.'));
      }
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.type !== 'opendubOffscreenAudioEvent') return;
    const payload = msg.payload || {};
    const audio = registry.get(payload.id);
    if (audio) audio._event(payload);
  });

  root.OpenDubOffscreenAudio = OffscreenAudio;
})(typeof self !== 'undefined' ? self : this);
