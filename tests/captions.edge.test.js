// Edge-case unit tests for the pure caption helpers: node tests/captions.edge.test.js
const assert = require('assert');
const C = require('../src/captions.js');

// 1. HTML entity decoding (numeric, hex, named; &amp; decoded last)
assert.strictEqual(C.decodeEntities('&#65;&#x42;&quot;'), 'AB"');
assert.strictEqual(C.decodeEntities('&apos;&lt;&gt;&nbsp;&amp;'), "'<> &");
assert.strictEqual(C.decodeEntities('&amp;lt;'), '&lt;', 'double-encoded entity stays literal');

// 2. Annotation stripping and whitespace normalization
assert.strictEqual(C.cleanText(' [Music] hello   world '), 'hello world');
assert.strictEqual(C.cleanText('[Applause]'), '');
assert.strictEqual(C.cleanText('keep [inaudible 00:12] here'), 'keep here');

// 3. Sentence split on a silence gap (default maxGap = 1.2 s)
const gapTok = [
  { t: 0, end: 1, text: 'first' },
  { t: 1, end: 2, text: 'part' },
  { t: 4, end: 5, text: 'second' } // 2 s gap after "part"
];
let segs = C.segment(gapTok);
assert.deepStrictEqual(segs.map((s) => s.text), ['first part', 'second']);

// 4. maxWords option: a wall of words without punctuation is cut
const wall = Array.from({ length: 9 }, (_, i) => ({ t: i * 0.5, end: i * 0.5 + 0.4, text: 'w' + i }));
segs = C.segment(wall, { maxDur: 60, maxWords: 4 });
assert.deepStrictEqual(segs.map((s) => s.text.length), [11, 11, 2], '9 words / maxWords=4 -> 3 sentences (4+4+1)');
assert.deepStrictEqual(segs.map((s) => s.id), [0, 1, 2], 'ids are sequential');

// 5. minDur: a short "Hello." alone does not close a sentence too early
const shortTok = [
  { t: 0, end: 0.4, text: 'Hi.' },
  { t: 0.6, end: 1.0, text: 'Welcome.' }
];
segs = C.segment(shortTok);
assert.strictEqual(segs.length, 1, 'punctuation before minDur does not split');
assert.strictEqual(segs[0].text, 'Hi. Welcome.');

// 6. slotEnd clamps to at least start + 0.3 s even when the next sentence starts immediately
const tight = [
  { t: 2, end: 3.5, text: 'a.' },   // overlaps the next line (both close on punctuation)
  { t: 2.1, end: 3.6, text: 'b.' }
];
segs = C.segment(tight);
assert.strictEqual(segs.length, 2);
assert.ok(Math.abs(segs[0].slotEnd - 2.3) < 1e-9, 'slotEnd >= start + 0.3');

// 7. Last sentence gets end + 1.5 s of slot
assert.ok(Math.abs(segs[1].slotEnd - (3.6 + 1.5)) < 1e-9);

// 8. json3: empty/whitespace segs are skipped, missing tOffsetMs defaults to 0
const j3 = JSON.stringify({ events: [
  { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: ' ' }, { utf8: 'ok' }] },
  { tStartMs: 5000, dDurationMs: 10, segs: [{ utf8: '\n' }] }
] });
const tok = C.parseTimedText(j3);
assert.strictEqual(tok.length, 1);
assert.strictEqual(tok[0].text, 'ok');
assert.strictEqual(tok[0].t, 1);
assert.ok(Math.abs(tok[0].end - 3) < 1e-9);

// 9. Tokens made only of annotations produce no sentence
assert.deepStrictEqual(C.segment([{ t: 0, end: 1, text: '[Music]' }, { t: 2, end: 3, text: '[Applause]' }]), []);

// 10. parseTimedText rejects null-ish input safely
assert.deepStrictEqual(C.parseTimedText(null), []);
assert.deepStrictEqual(C.parseTimedText('   '), []);

console.log('✔ captions edge tests pass');
