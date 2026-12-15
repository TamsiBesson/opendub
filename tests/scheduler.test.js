// Simulation du planificateur avec une fausse vidéo et un faux Audio : node tests/scheduler.test.js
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
s.start(); clearInterval(s.timer); // on pilote _tick à la main

s._tick();
assert.strictEqual(played.length, 1); assert.strictEqual(played[0].url, 'a');
assert.strictEqual(played[0].playbackRate, 1, 'clip court : vitesse normale');
played[0].onended();

video.currentTime = 3; s._tick();
assert.strictEqual(played[1].url, 'b');
assert.ok(Math.abs(played[1].playbackRate - 1.2) < 1e-9, 'clip de 3,6 s dans 3 s : x1,2');
played[1].onended();

video.currentTime = 7; s._tick();              // clip 2 pas prêt, 1 s de retard : on attend
assert.strictEqual(played.length, 2); assert.deepStrictEqual(skips, []);
video.currentTime = 8.5; s._tick();            // 2,5 s de retard > 2 : abandon
assert.deepStrictEqual(skips, [2]);

// saut en arrière : la phrase 1 est rejouée
video.currentTime = 2.9; listeners.seeking(); video.currentTime = 3.05; s._tick();
assert.strictEqual(played[2].url, 'b');

// vidéo en x1,5 : la voix suit la vitesse de la vidéo
played[2].onended();
video.playbackRate = 1.5; video.currentTime = 0; listeners.seeking(); s._tick();
assert.ok(Math.abs(played[3].playbackRate - 1.5) < 1e-9);
s.stop();
console.log('✔ planificateur OK');
