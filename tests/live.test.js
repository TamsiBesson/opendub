'use strict';
const assert = require('node:assert/strict');
const {
  LiveTurnBuffer,
  chunkLiveText,
  mapTurnToVideo,
  floatToPcm16,
  resampleFloat32
} = require('../src/live.js');

{
  const b = new LiveTurnBuffer({ closeDelayMs: 100 });
  assert.deepEqual(b.push({ type: 'turn.start', time_s: 2 }, 1000), []);
  b.push({ type: 'transcription.text.delta', text: 'Bonjour' }, 1010);
  b.push({ type: 'transcription.text.delta', text: ' tout le monde.' }, 1020);
  assert.deepEqual(b.push({ type: 'turn.end', time_s: 4 }, 1030), []);
  // Late words are accepted during the closing grace period.
  b.push({ type: 'transcription.text.delta', text: ' Bienvenue.' }, 1040);
  const done = b.push({ type: 'tick' }, 1131);
  assert.equal(done.length, 1);
  assert.equal(done[0].text, 'Bonjour tout le monde. Bienvenue.');
  assert.equal(done[0].start, 2);
  assert.equal(done[0].end, 4);
  assert.equal(b.current, null);
}

{
  const b = new LiveTurnBuffer({ closeDelayMs: 1000 });
  b.push({ type: 'turn.start', time_s: 0 }, 0);
  b.push({ type: 'transcription.text.delta', text: 'One' }, 1);
  b.push({ type: 'turn.end', time_s: 1 }, 2);
  // A new turn force-closes a previous turn even if its grace period elapsed.
  const done = b.push({ type: 'turn.start', time_s: 2 }, 3);
  assert.equal(done.length, 1);
  assert.equal(done[0].text, 'One');
  assert.deepEqual(b.flush(), []);
}

{
  const b = new LiveTurnBuffer({ closeDelayMs: 0 });
  b.push({ type: 'turn.start', time_s: 0 }, 0);
  b.push({ type: 'transcription.text.delta', text: 'Immediate' }, 1);
  const done = b.push({ type: 'turn.end', time_s: 1 }, 2);
  assert.equal(done.length, 1);
  assert.equal(done[0].text, 'Immediate');
}

{
  const chunks = chunkLiveText('One sentence. Another sentence! A third?', 4);
  assert.deepEqual(chunks, ['One sentence. Another sentence!', 'A third?']);
  const long = chunkLiveText('one two three four five six seven eight nine ten', 4);
  assert.equal(long.length, 3);
  assert.ok(long.every((x) => x.split(/\s+/).length <= 4));
  assert.deepEqual(chunkLiveText('   ', 40), []);
}

{
  const mapped = mapTurnToVideo(
    { start: 10, end: 12, text: 'hello' },
    { audioTime: 8, videoTime: 100, rate: 1.5 },
    { delayMs: 4000, currentVideoTime: 100 }
  );
  assert.equal(mapped.start, 107);
  assert.equal(mapped.end, 110);
  const late = mapTurnToVideo(
    { start: 1, end: null, text: 'five words are here' },
    { audioTime: 0, videoTime: 0, rate: 1 },
    { delayMs: 0, currentVideoTime: 50 }
  );
  assert.equal(late.start, 50.15);
  assert.ok(late.end > late.start);
}

{
  const pcm = floatToPcm16(new Float32Array([-2, -0.5, 0, 0.5, 2]));
  const view = new DataView(pcm);
  assert.equal(view.getInt16(0, true), -32768);
  assert.equal(view.getInt16(2, true), -16384);
  assert.equal(view.getInt16(4, true), 0);
  assert.equal(view.getInt16(6, true), 16383);
  assert.equal(view.getInt16(8, true), 32767);
  const down = resampleFloat32(new Float32Array([0, 1, 0, -1]), 4, 2);
  assert.equal(down.length, 2);
  assert.deepEqual(Array.from(down), [0, 0]);
  const same = resampleFloat32(new Float32Array([1, 2]), 16000, 16000);
  assert.deepEqual(Array.from(same), [1, 2]);
}

console.log('live tests: OK');
