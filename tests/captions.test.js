// Unit tests for the pure functions: node tests/captions.test.js
const assert = require('assert');
const C = require('../src/captions.js');

// 1. Auto-generated json3 (ASR): words with offsets, no punctuation
const asr = JSON.stringify({ events: [
  { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'so' }, { utf8: ' today', tOffsetMs: 300 }, { utf8: ' we', tOffsetMs: 700 }, { utf8: ' learn', tOffsetMs: 1000 }] },
  { tStartMs: 2000, dDurationMs: 10, aAppend: 1, segs: [{ utf8: '\n' }] },
  { tStartMs: 2100, dDurationMs: 1500, segs: [{ utf8: 'gradient' }, { utf8: ' descent', tOffsetMs: 400 }] },
  { tStartMs: 6000, dDurationMs: 1500, segs: [{ utf8: '[Music]' }] },
  { tStartMs: 9000, dDurationMs: 2000, segs: [{ utf8: 'next' }, { utf8: ' topic', tOffsetMs: 500 }] }
]});
let segs = C.segment(C.parseTimedText(asr));
assert.deepStrictEqual(segs.map(s => s.text), ['so today we learn gradient descent', 'next topic']);
assert.strictEqual(segs[0].start, 0);
assert.ok(Math.abs(segs[0].slotEnd - 9) < 1e-9, 'slotEnd = start of the next sentence');

// 2. Manual json3: full lines with punctuation
const manual = JSON.stringify({ events: [
  { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Welcome to the course.' }] },
  { tStartMs: 3600, dDurationMs: 2000, segs: [{ utf8: 'In this lesson,' }] },
  { tStartMs: 5600, dDurationMs: 2400, segs: [{ utf8: 'we compute the loss &amp; its gradient.' }] }
]});
segs = C.segment(C.parseTimedText(manual));
assert.deepStrictEqual(segs.map(s => s.text), ['Welcome to the course.', 'In this lesson, we compute the loss &amp; its gradient.']);

// 3. srv3 XML with words and HTML entities
const srv3 = '<?xml version="1.0"?><timedtext format="3"><body>' +
  '<p t="500" d="2000"><s>Hello</s><s t="400"> world.</s></p>' +
  '<p t="3000" d="1500">It&#39;s &amp; done!</p></body></timedtext>';
segs = C.segment(C.parseTimedText(srv3));
assert.deepStrictEqual(segs.map(s => s.text), ['Hello world.', "It's & done!"]);
assert.strictEqual(segs[0].start, 0.5);

// 4. Legacy XML format
const legacy = '<transcript><text start="1.5" dur="2">First line.</text><text start="4" dur="1.8">Second line.</text></transcript>';
segs = C.segment(C.parseTimedText(legacy));
assert.deepStrictEqual(segs.map(s => [s.start, s.text]), [[1.5, 'First line.'], [4, 'Second line.']]);

// 5. WebVTT
const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.500\nThe <c>encoder</c> maps x.\n\n00:00:04.000 --> 00:00:06.000\nThen we predict.\n';
segs = C.segment(C.parseTimedText(vtt));
assert.deepStrictEqual(segs.map(s => s.text), ['The encoder maps x.', 'Then we predict.']);

// 6. Split on max duration without punctuation (12 s)
const long = JSON.stringify({ events: Array.from({ length: 30 }, (_, i) => ({ tStartMs: i * 1000, dDurationMs: 1000, segs: [{ utf8: 'word' + i }] })) });
segs = C.segment(C.parseTimedText(long));
assert.ok(segs.length >= 2 && segs.every(s => s.end - s.start <= 13.01), 'no sentence longer than 13 s');

// 7. Empty input and unknown format
assert.deepStrictEqual(C.parseTimedText(''), []);
assert.throws(() => C.parseTimedText('n importe quoi'));

console.log('✔ all tests pass');
