// Scheduler simulation with a fake video and a fake Audio: node tests/scheduler.test.js
const assert = require('assert');
const played = [];
global.Audio = class {
  constructor(url) { this.url = url; this.playbackRate = 1; }
  play() { played.push(this); return Promise.resolve(); }
  pause() { this.paused = true; }
  removeAttribute() {}
};
const Scheduler = require('../src/scheduler.js');

const listeners = {};
const video = {
  currentTime: 0, paused: false, seeking: false, playbackRate: 1,
  addEventListener: (e, f) => { listeners[e] = f; }, removeEventListener: () => {}
};
const segments = [
  { id: 0, start: 0, slotEnd: 3 },
  { id: 1, start: 3, slotEnd: 6 },
  { id: 2, start: 6, slotEnd: 9 }
];
const clips = { 0: { url: 'a', duration: 2 }, 1: { url: 'b', duration: 3.6 }, 2: null };
const skips = [];
const s = new Scheduler({ video, segments, getClip: (id) => clips[id], maxSpeedup: 1.3, onEvent: (k, seg) => k === 'skip' && skips.push(seg.id) });
s.start(); clearInterval(s.timer); // drive _tick by hand

s._tick();
assert.strictEqual(played.length, 1); assert.strictEqual(played[0].url, 'a');
assert.strictEqual(played[0].playbackRate, 1, 'short clip: normal speed');
played[0].onended();

video.currentTime = 3; s._tick();
assert.strictEqual(played[1].url, 'b');
assert.ok(Math.abs(played[1].playbackRate - 1.2) < 1e-9, '3.6 s clip in a 3 s slot: x1.2');
played[1].onended();

video.currentTime = 5; s._tick();              // step forward gradually: a jump over 3 s counts as a seek
video.currentTime = 7; s._tick();              // clip 2 not ready, 1 s late: wait
assert.strictEqual(played.length, 2); assert.deepStrictEqual(skips, []);
video.currentTime = 8.5; s._tick();            // 2.5 s late > 2: drop
assert.deepStrictEqual(skips, [2]);

// seek backwards: sentence 1 plays again
video.currentTime = 2.9; listeners.seeking(); video.currentTime = 3.05; s._tick();
assert.strictEqual(played[2].url, 'b');

// video at x1.5: the voice follows the video speed
played[2].onended();
video.playbackRate = 1.5; video.currentTime = 0; listeners.seeking(); s._tick();
assert.ok(Math.abs(played[3].playbackRate - 1.5) < 1e-9);
played[3].onended();

// time jump without a 'seeking' event (ad break ending): the pointer follows
video.playbackRate = 1; video.currentTime = 0; listeners.seeking(); s._tick(); played[played.length - 1].onended();
const n = played.length;
video.currentTime = 6.1; s._tick();
assert.strictEqual(played.length, n, 'jump detected: nothing stale is played');
clips[2] = { url: 'c', duration: 2 };
video.currentTime = 5.9; listeners.seeking(); video.currentTime = 6.05; s._tick();
assert.strictEqual(played[played.length - 1].url, 'c');

// blocked (ad showing): silent
let blocked = true;
const s2 = new Scheduler({ video, segments, getClip: (id) => clips[id], isBlocked: () => blocked });
s2.start(); clearInterval(s2.timer);
const n2 = played.length;
video.currentTime = 0; listeners.seeking(); s2._tick();
assert.strictEqual(played.length, n2, 'no voice while blocked');
blocked = false; s2._tick();
assert.strictEqual(played.length, n2 + 1);
s2.stop();
s.stop();
console.log('✔ scheduler OK');
