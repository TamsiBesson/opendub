// Syncs voice clips with the video: fires each sentence at its timestamp,
// slightly speeds up the voice (pitch preserved) when it overruns its slot,
// and follows pause, play, seeking and playback-rate changes.
(function (root) {
  'use strict';

  class DubScheduler {
    /**
     * @param {object} o
     * @param {HTMLVideoElement} o.video
     * @param {Array<{id:number,start:number,slotEnd:number}>} o.segments
     * @param {(id:number) => ({url:string,duration:number}|null)} o.getClip
     * @param {number} [o.maxSpeedup=1.3]
     * @param {number} [o.lateSkip=2]  max lateness in seconds before a sentence is dropped
     * @param {() => boolean} [o.isBlocked]  true while dubbing must stay silent (e.g. during an ad)
     * @param {(kind:string, info:any) => void} [o.onEvent]
     * @param {(url:string, clip:object) => object} [o.createAudio] custom output, e.g. an offscreen document
     */
    constructor(o) {
      this.video = o.video;
      this.segments = o.segments;
      this.getClip = o.getClip;
      this.createAudio = o.createAudio || ((url) => new Audio(url));
      this.maxSpeedup = o.maxSpeedup || 1.3;
      this.lateSkip = o.lateSkip || 2;
      this.onEvent = o.onEvent || (() => {});
      this.isBlocked = o.isBlocked || (() => false);
      this.lastT = null;
      this.queue = [];
      this.current = null;
      this.next = 0;
      this.running = false;

      this._onSeek = () => { this._stopAudio(); this._resetPointer(); this.lastT = null; };
      this._onPause = () => { if (this.current) this.current.audio.pause(); };
      this._onPlay = () => { if (this.current) this.current.audio.play().catch(() => {}); };
      this._onRate = () => {
        if (this.current) this.current.audio.playbackRate = (this.video.playbackRate || 1) * this.current.rel;
      };
    }

    start() {
      this.running = true;
      this._resetPointer();
      this.video.addEventListener('seeking', this._onSeek);
      this.video.addEventListener('pause', this._onPause);
      this.video.addEventListener('play', this._onPlay);
      this.video.addEventListener('ratechange', this._onRate);
      this.timer = setInterval(() => this._tick(), 60);
    }

    stop() {
      this.running = false;
      clearInterval(this.timer);
      this.video.removeEventListener('seeking', this._onSeek);
      this.video.removeEventListener('pause', this._onPause);
      this.video.removeEventListener('play', this._onPlay);
      this.video.removeEventListener('ratechange', this._onRate);
      this._stopAudio();
    }

    // Index of the current or upcoming sentence (used for prefetching).
    indexAt(t) {
      let i = 0;
      while (i < this.segments.length && this.segments[i].slotEnd <= t) i++;
      return i;
    }

    _resetPointer() {
      const t = this.video.currentTime;
      let i = 0;
      while (i < this.segments.length && this.segments[i].start < t - 0.25) i++;
      this.next = i;
    }

    _tick() {
      if (!this.running) return;
      if (this.isBlocked()) { if (this.current) this._stopAudio(); this.lastT = null; return; }
      const t = this.video.currentTime;
      // time jump without a 'seeking' event (e.g. the player swapping sources after an ad)
      if (this.lastT != null && Math.abs(t - this.lastT) > 3) { this._stopAudio(); this._resetPointer(); }
      this.lastT = t;
      if (this.video.paused || this.video.seeking) return;
      while (this.next < this.segments.length) {
        const seg = this.segments[this.next];
        if (seg.start > t) break;
        const late = t - seg.start;
        const clip = this.getClip(seg.id);
        if (!clip) {
          // voice not ready yet: wait a little, then drop this sentence
          if (late > this.lateSkip) { this.next++; this.onEvent('skip', seg); continue; }
          break;
        }
        this.next++;
        if (late > this.lateSkip + 1) { this.onEvent('skip', seg); continue; }
        if (this.current) this.queue.push({ seg, clip });
        else this._play(seg, clip);
      }
    }

    _play(seg, clip) {
      const base = this.video.playbackRate || 1;
      // video time left before the next sentence
      const avail = Math.max(seg.slotEnd - this.video.currentTime, 0.3);
      const rel = Math.min(Math.max(clip.duration / avail, 1), this.maxSpeedup);
      const audio = this.createAudio(clip.url, clip);
      audio.preservesPitch = true;
      audio.playbackRate = base * rel;
      this.current = { seg, clip, audio, rel };
      const done = () => {
        if (this.current && this.current.audio === audio) {
          this.current = null;
          this._drain();
        }
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch((err) => { this.onEvent('error', err); done(); });
    }

    _drain() {
      while (this.queue.length) {
        const q = this.queue.shift();
        if (this.video.currentTime - q.seg.start > this.lateSkip + 2) { this.onEvent('skip', q.seg); continue; }
        this._play(q.seg, q.clip);
        return;
      }
    }

    _stopAudio() {
      if (this.current) {
        this.current.audio.pause();
        this.current.audio.removeAttribute('src');
      }
      this.current = null;
      this.queue = [];
    }
  }

  root.OpenDubScheduler = DubScheduler;
  if (typeof module !== 'undefined' && module.exports) module.exports = DubScheduler;
})(typeof self !== 'undefined' ? self : this);
