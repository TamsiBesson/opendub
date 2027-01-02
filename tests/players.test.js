// Simulated unit tests for the per-tab player registry: node tests/players.test.js
// These are NOT Chrome tests: real multi-frame selection on Udacity remains unvalidated.
'use strict';
const assert = require('node:assert/strict');
const { createPlayerRegistry, STALE_MS } = require('../src/players.js');

// 1. A single frame behaves like the previous single-frame registry.
{
  const r = createPlayerRegistry();
  assert.equal(r.register(7, 0, { videoId: 'abc' }, 1000), true);
  assert.equal(r.select(7, 2000).frameId, 0);
  assert.equal(r.select(7, 2000).videoId, 'abc');
}

// 2. Several frames in one tab: all stay registered.
{
  const r = createPlayerRegistry();
  r.register(7, 0, { videoId: 'a' }, 1000);
  r.register(7, 12, { videoId: 'b' }, 2000);
  const frames = r.frames(7, 3000);
  assert.deepEqual(frames.map((f) => f.frameId).sort(), [0, 12]);
}

// 3. The playing frame wins even with an older heartbeat.
{
  const r = createPlayerRegistry();
  r.register(7, 0, { videoId: 'a', playing: true }, 1000);
  r.register(7, 12, { videoId: 'b' }, 5000); // newer but paused
  assert.equal(r.select(7, 6000).frameId, 0);
}

// 4. Without a playing frame, the most recent heartbeat wins.
{
  const r = createPlayerRegistry();
  r.register(7, 0, { videoId: 'a' }, 1000);
  r.register(7, 12, { videoId: 'b' }, 5000);
  assert.equal(r.select(7, 6000).frameId, 12);
}

// 5. Playing frames tie: the most recent heartbeat wins.
{
  const r = createPlayerRegistry();
  r.register(7, 0, { playing: true }, 1000);
  r.register(7, 12, { playing: true }, 2000);
  assert.equal(r.select(7, 3000).frameId, 12);
}

// 6. Playing flag follows the latest heartbeat for a given frame.
{
  const r = createPlayerRegistry();
  r.register(7, 0, { playing: true }, 1000);
  r.register(7, 0, { playing: false }, 2000);
  assert.equal(r.select(7, 3000).frameId, 0, 'no playing frame: fallback to the only registered frame');
  r.register(7, 12, { playing: false }, 2500);
  assert.equal(r.select(7, 3000).frameId, 12, 'fallback: most recent heartbeat');
}

// 7. Stale frames are pruned and an empty tab disappears.
{
  const r = createPlayerRegistry();
  r.register(7, 0, {}, 1000);
  r.register(7, 12, {}, 1000);
  assert.equal(r.frames(7, 1000 + STALE_MS + 1).length, 0);
  assert.equal(r.select(7, 1000 + STALE_MS + 1), null);
  assert.equal(r.frames(7, 20000).length, 0);
}

// 8. A stale frame does not hide a fresh one in the same tab.
{
  const r = createPlayerRegistry();
  r.register(7, 0, {}, 1000);
  r.register(7, 12, { playing: true }, 1000 + STALE_MS);
  const selected = r.select(7, 1000 + STALE_MS + 1);
  assert.equal(selected.frameId, 12);
}

// 9. clearTab removes everything for that tab only.
{
  const r = createPlayerRegistry();
  r.register(7, 0, {}, 1000);
  r.register(9, 0, {}, 1000);
  assert.equal(r.clearTab(7), true);
  assert.equal(r.select(7, 1500), null);
  assert.equal(r.select(9, 1500).frameId, 0);
}

// 10. Invalid arguments are rejected.
{
  const r = createPlayerRegistry();
  assert.equal(r.register(null, 0, {}, 1000), false);
  assert.equal(r.register(7, 1.5, {}, 1000), false);
  assert.equal(r.select(42, 1000), null);
  assert.deepEqual(r.frames(42, 1000), []);
  assert.deepEqual(r.ranked(42, 1000), []);
}

// 11. ranked() orders frames by preference: playing first, then recency.
{
  const r = createPlayerRegistry();
  r.register(7, 0, { videoId: 'a' }, 5000);                 // newest but paused
  r.register(7, 12, { videoId: 'b', playing: true }, 1000); // playing wins
  r.register(7, 30, { videoId: 'c' }, 2000);                // paused, older heartbeat
  assert.deepEqual(r.ranked(7, 6000).map((f) => f.frameId), [12, 0, 30]);
  assert.equal(r.ranked(7, 6000)[0].frameId, r.select(7, 6000).frameId,
    'ranked()[0] agrees with select() when a playing frame exists');
}

// 12. ranked() prunes stale frames exactly like frames() and select().
{
  const r = createPlayerRegistry();
  r.register(7, 0, { playing: true }, 1000);
  r.register(7, 12, {}, 1000 + STALE_MS);
  const ranked = r.ranked(7, 1000 + STALE_MS + 1);
  assert.deepEqual(ranked.map((f) => f.frameId), [12]);
  assert.equal(ranked.length, 1, 'only the fresh frame remains ranked');
}

console.log('players registry tests: OK');
