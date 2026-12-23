'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');

// The sandbox has no npm installation. Supply a tiny ws-shaped module so the HTTP
// server can be tested with its real routing and mocked Mistral fetch implementation.
class FakeWebSocket {}
class FakeWebSocketServer {
  constructor(options) { this.options = options; }
  handleUpgrade() { throw new Error('Not used in HTTP tests'); }
}
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ws') return { WebSocket: FakeWebSocket, WebSocketServer: FakeWebSocketServer };
  return originalLoad.call(this, request, parent, isMain);
};
const { createOpenDubServer, allowedOrigin } = require('../server/index.js');
Module._load = originalLoad;

async function main() {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/v1/chat/completions')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { content: '{"t":[{"id":0,"x":"Bonjour le monde"}]}' } }]
        })
      };
    }
    if (url.endsWith('/v1/audio/speech')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ audio_data: 'AQIDBA==' }) };
    }
    throw new Error('Unexpected mocked URL: ' + url);
  };

  const app = createOpenDubServer({
    token: 'test-token-123456',
    apiKey: 'mistral-secret',
    fetchImpl,
    WebSocketClass: FakeWebSocket,
    logger: { log() {}, error() {} }
  });
  const address = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { authorization: 'Bearer test-token-123456', 'content-type': 'application/json' };

  try {
    const health = await fetch(base + '/health', { headers }).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.authorized, true);
    assert.equal(health.mistralConfigured, true);

    const translationResponse = await fetch(base + '/api/translate', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        items: [{ id: 0, text: 'Hello world' }],
        context: [], glossary: ['embedding'],
        sourceLang: 'en', targetLang: 'fr', model: 'mistral-5-flash'
      })
    });
    assert.equal(translationResponse.status, 200);
    const translation = await translationResponse.json();
    assert.equal(translation.translations['0'], 'Bonjour le monde');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.headers.authorization, 'Bearer mistral-secret');
    const translationRequest = JSON.parse(calls[0].options.body);
    assert.equal(translationRequest.model, 'mistral-5-flash');
    assert.equal(translationRequest.temperature, 0.2);

    const ttsResponse = await fetch(base + '/api/tts', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text: 'Bonjour', model: 'voxtral-mini-tts-3-1', voiceId: 'voice_592', language: 'fr'
      })
    });
    assert.equal(ttsResponse.status, 200);
    assert.deepEqual(await ttsResponse.json(), { b64: 'AQIDBA==', mime: 'audio/mpeg' });
    assert.equal(calls.length, 2);
    const ttsRequest = JSON.parse(calls[1].options.body);
    assert.equal(ttsRequest.voice_id, 'voice_592');
    assert.equal(ttsRequest.response_format, 'mp3');
    assert.equal(ttsRequest.watermarking, true);

    const beforeRejected = calls.length;
    const badToken = await fetch(base + '/api/tts', {
      method: 'POST',
      headers: Object.assign({}, headers, { authorization: 'Bearer wrong' }),
      body: '{}'
    });
    assert.equal(badToken.status, 401);
    const badModel = await fetch(base + '/api/translate', {
      method: 'POST', headers,
      body: JSON.stringify({ items: [{ id: 0, text: 'Hello' }], model: 'unapproved-model' })
    });
    assert.equal(badModel.status, 400);
    assert.equal(calls.length, beforeRejected, 'rejected requests must not reach Mistral');
    assert.equal(JSON.stringify(translation).includes('mistral-secret'), false);
  } finally {
    app.server.closeAllConnections();
    await app.close();
  }

  const nonLoopback = createOpenDubServer({
    token: 'test-token-123456', apiKey: 'x', fetchImpl,
    WebSocketClass: FakeWebSocket, logger: { log() {}, error() {} }
  });
  await assert.rejects(() => nonLoopback.listen(0, '0.0.0.0'), /non-loopback/);
  assert.equal(allowedOrigin('chrome-extension://abcdefghijklmnop'), true);
  assert.equal(allowedOrigin('https://example.com'), false);
  assert.equal(allowedOrigin('http://127.0.0.1:8787'), true);

  console.log('server tests: OK');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
