'use strict';
const assert = require('node:assert/strict');
const P = require('../server/protocol.js');

{
  const body = P.validateTranslate({
    items: [{ id: 0, text: '  Hello world  ' }],
    context: ['Previous lesson'], glossary: ['embedding'],
    sourceLang: 'en', targetLang: 'fr', model: 'mistral-5-flash'
  });
  assert.equal(body.items[0].text, 'Hello world');
  assert.equal(body.targetLang, 'fr');
  assert.throws(() => P.validateTranslate({ items: [{ id: 0, text: 'hello' }], model: 'not-allowed' }), /model|allows/i);
  assert.throws(() => P.validateTranslate({ items: [], model: 'mistral-5-flash' }), /items/i);
}

{
  const body = P.validateTts({
    text: 'Bonjour', model: 'voxtral-mini-tts-3-1', voiceId: 'voice_592', language: 'fr'
  });
  assert.equal(body.voiceId, 'voice_592');
  assert.throws(() => P.validateTts({ text: 'Bonjour', model: 'other', voiceId: 'voice_592' }), /allows/i);
  assert.throws(() => P.validateTts({ text: 'Bonjour', model: 'voxtral-mini-tts-3-1', voiceId: 'bad id' }), /voice/i);
}

{
  const body = P.validateRealtimeStart({
    model: 'voxtral-mini-transcribe-realtime-3-1', sampleRate: 16000,
    sourceLang: 'en', targetStreamingDelayMs: 480
  });
  assert.equal(body.session.audio_format.sample_rate, 16000);
  assert.equal(body.session.target_streaming_delay_ms, 480);
  assert.equal(body.session.audio_format.encoding, 'pcm_s16le');
  assert.throws(() => P.validateRealtimeStart({ model: 'voxtral-mini-tts-3-1', sampleRate: 16000 }), /allows/i);
  assert.throws(() => P.validateRealtimeStart({ model: 'voxtral-mini-transcribe-realtime-3-1', sampleRate: 4000 }), /sample rate/i);
}

{
  assert.equal(P.safeEqual('abc', 'abc'), true);
  assert.equal(P.safeEqual('abc', 'abd'), false);
  assert.equal(P.safeEqual('abc', 'longer'), false);
  assert.equal(P.safeEqual('', ''), false);
  const parsed = P.parseJsonLoose('```json\n{"t":[{"id":0,"x":"Bonjour"}]}\n```');
  const out = P.translationsFromResponse(JSON.stringify(parsed), [{ id: 0, text: 'Hello' }]);
  assert.equal(out['0'], 'Bonjour');
  assert.throws(() => P.translationsFromResponse('{"t":[]}', [{ id: 0, text: 'Hello' }]), /missing/i);
  const pcm = P.validateAudioMessage({ audio: Buffer.from([1, 0, 2, 0]).toString('base64') });
  assert.equal(Buffer.from(pcm, 'base64').length, 4);
  assert.throws(() => P.validateAudioMessage({ audio: 'AQ==' }), /16-bit|non-empty/i);
}

console.log('protocol tests: OK');
