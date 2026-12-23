// Pure helpers for the experimental live-audio path.
// The realtime API gives turn events a time in the audio stream, but text deltas have no timestamps.
// LiveTurnBuffer therefore keeps a turn open briefly after turn.end so late words can arrive.
(function (root) {
  'use strict';

  const finite = (value) => typeof value === 'number' && Number.isFinite(value);
  const words = (text) => String(text || '').trim().split(/\s+/).filter(Boolean);

  class LiveTurnBuffer {
    constructor(opts) {
      const o = opts || {};
      const closeDelay = Number(o.closeDelayMs);
      this.closeDelayMs = Number.isFinite(closeDelay) && closeDelay >= 0 ? closeDelay : 900;
      this.current = null;
      this.nextId = 0;
    }

    _newTurn(start) {
      return { id: this.nextId++, start: finite(start) ? start : null, end: null, text: '', endedAt: null };
    }

    _finish(turn, fallbackEnd) {
      if (!turn) return null;
      this.current = null;
      const text = String(turn.text || '').replace(/\s+/g, ' ').trim();
      if (!text) return null;
      const end = finite(turn.end) ? turn.end : (finite(fallbackEnd) ? fallbackEnd : null);
      return { id: turn.id, start: turn.start, end, text };
    }

    // Returns completed turns. receivedAt is the local receipt time, not the audio timestamp.
    push(event, receivedAt) {
      const now = finite(receivedAt) ? receivedAt : Date.now();
      const completed = [];
      if (!event || typeof event.type !== 'string') return completed;

      if (event.type === 'turn.start') {
        const previous = this._finish(this.current, event.time_s);
        if (previous) completed.push(previous);
        this.current = this._newTurn(event.time_s);
      } else if (event.type === 'transcription.text.delta') {
        if (!this.current) this.current = this._newTurn(null);
        this.current.text += typeof event.text === 'string' ? event.text : '';
      } else if (event.type === 'turn.end') {
        if (!this.current) this.current = this._newTurn(event.time_s);
        if (finite(event.time_s)) this.current.end = event.time_s;
        this.current.endedAt = now;
      } else if (event.type === 'transcription.flush_done') {
        if (this.current && this.current.endedAt != null) {
          const done = this._finish(this.current, this.current.end);
          if (done) completed.push(done);
        }
      }

      // Do not close on turn.end immediately: the docs warn that the last words can arrive later.
      if (this.current && this.current.endedAt != null && now - this.current.endedAt >= this.closeDelayMs) {
        const done = this._finish(this.current, this.current.end);
        if (done) completed.push(done);
      }
      return completed;
    }

    flush() {
      const done = this._finish(this.current, this.current && this.current.end);
      return done ? [done] : [];
    }
  }

  // Split a turn into speakable chunks without allowing a monologue to become one giant audio clip.
  function chunkLiveText(text, maxWords) {
    const limit = Math.max(4, Number(maxWords) || 40);
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const sentences = clean.match(/[^.!?…]+[.!?…]+(?:[\"')\]]+)?|[^.!?…]+$/g) || [clean];
    const out = [];
    let current = '';
    const flush = () => {
      if (current.trim()) out.push(current.trim());
      current = '';
    };
    for (const raw of sentences) {
      const sentence = raw.trim();
      if (!sentence) continue;
      if (words(sentence).length > limit) {
        flush();
        const parts = words(sentence);
        for (let i = 0; i < parts.length; i += limit) out.push(parts.slice(i, i + limit).join(' '));
        continue;
      }
      const candidate = current ? current + ' ' + sentence : sentence;
      if (current && words(candidate).length > limit) {
        flush();
        current = sentence;
      } else current = candidate;
    }
    flush();
    return out;
  }

  // Map a turn's audio-stream timestamps onto the video timeline.
  // This is intentionally approximate: seeking, variable playback rates and capture latency need calibration.
  function mapTurnToVideo(turn, anchor, opts) {
    const o = opts || {};
    const a = anchor || {};
    const rate = finite(a.rate) && a.rate > 0 ? a.rate : 1;
    const audioOrigin = finite(a.audioTime) ? a.audioTime : 0;
    const videoOrigin = finite(a.videoTime) ? a.videoTime : 0;
    const delay = Math.max(0, Number(o.delayMs) || 0) / 1000;
    const now = finite(o.currentVideoTime) ? o.currentVideoTime : videoOrigin;
    const map = (value) => finite(value) ? videoOrigin + (value - audioOrigin) * rate + delay : null;
    let start = map(turn.start);
    let end = map(turn.end);
    // If processing took longer than the intended lag, play as soon as possible instead of dropping the turn.
    if (start == null || start < now - 0.5) start = now + 0.15;
    if (end == null || end <= start) {
      const estimated = Math.max(1, Math.min(12, words(turn.text).length / 2.5));
      end = start + estimated;
    }
    return { start, end };
  }

  function floatToPcm16(samples) {
    const input = samples || new Float32Array(0);
    const out = new ArrayBuffer(input.length * 2);
    const view = new DataView(out);
    for (let i = 0; i < input.length; i++) {
      const sample = Math.max(-1, Math.min(1, Number(input[i]) || 0));
      view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    return out;
  }

  // Small linear resampler used only when the browser refuses a 16 kHz AudioContext.
  function resampleFloat32(input, fromRate, toRate) {
    const source = input || new Float32Array(0);
    const from = Number(fromRate) || 16000;
    const to = Number(toRate) || 16000;
    if (from === to || !source.length) return new Float32Array(source);
    const length = Math.max(1, Math.floor(source.length * to / from));
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const position = i * from / to;
      const left = Math.floor(position);
      const right = Math.min(left + 1, source.length - 1);
      const mix = position - left;
      out[i] = source[left] * (1 - mix) + source[right] * mix;
    }
    return out;
  }

  const api = { LiveTurnBuffer, chunkLiveText, mapTurnToVideo, floatToPcm16, resampleFloat32 };
  root.OpenDubLive = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
