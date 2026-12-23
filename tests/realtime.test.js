'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

class FakeDownstream extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
  }
  send(data) { this.sent.push(JSON.parse(String(data))); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

class FakeWebSocketServer {
  constructor(options) { this.options = options; this.lastClient = null; }
  handleUpgrade(_req, _socket, _head, callback) {
    const client = new FakeDownstream();
    this.lastClient = client;
    callback(client);
  }
}

class FakeUpstream extends EventEmitter {
  constructor(url, protocols, options) {
    super();
    this.url = url;
    this.protocols = protocols;
    this.options = options;
    this.readyState = 0;
    this.sent = [];
    FakeUpstream.instances.push(this);
    setImmediate(() => {
      this.readyState = 1;
      this.emit('open');
      this.emit('message', Buffer.from(JSON.stringify({ type: 'session.created' })));
    });
  }
  send(data) {
    const message = JSON.parse(String(data));
    this.sent.push(message);
    if (message.type === 'session.update') {
      setImmediate(() => this.emit('message', Buffer.from(JSON.stringify({
        type: 'session.updated', session: message.session
      }))));
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}
FakeUpstream.instances = [];

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'ws') return { WebSocket: FakeUpstream, WebSocketServer: FakeWebSocketServer };
  return originalLoad.call(this, request, parent, isMain);
};
const { createOpenDubServer } = require('../server/index.js');
Module._load = originalLoad;

const waitFor = async (predicate, label) => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for ' + label);
};

async function main() {
  const app = createOpenDubServer({
    token: 'test-token-123456',
    apiKey: 'mistral-secret',
    fetchImpl: async () => { throw new Error('HTTP fetch not expected'); },
    WebSocketClass: FakeUpstream,
    logger: { log() {}, error() {} }
  });
  const address = await app.listen(0, '127.0.0.1');
  assert.ok(address.port > 0);

  const upgrade = (token) => {
    const socket = {
      writes: [],
      destroyed: false,
      write(value) { this.writes.push(value); },
      destroy() { this.destroyed = true; }
    };
    const req = {
      url: '/api/realtime',
      headers: { 'sec-websocket-protocol': `opendub, ${token}` }
    };
    app.server.emit('upgrade', req, socket, Buffer.alloc(0));
    return socket;
  };

  try {
    const rejected = upgrade('wrong');
    assert.equal(rejected.destroyed, true);
    assert.equal(app.wss.lastClient, null);

    upgrade('test-token-123456');
    const client = app.wss.lastClient;
    assert.ok(client, 'valid upgrade creates a downstream client');
    client.emit('message', Buffer.from(JSON.stringify({
      type: 'start',
      model: 'voxtral-mini-transcribe-realtime-3-1',
      sampleRate: 16000,
      sourceLang: 'en',
      targetStreamingDelayMs: 480,
      contextBias: ['embedding']
    })));

    await waitFor(() => FakeUpstream.instances.length === 1, 'upstream connection');
    const upstream = FakeUpstream.instances[0];
    assert.match(upstream.url, /voxtral-mini-transcribe-realtime-3-1$/);
    assert.equal(upstream.options.headers.authorization, 'Bearer mistral-secret');
    await waitFor(() => client.sent.some((x) => x.type === 'ready'), 'ready event');
    const update = upstream.sent.find((x) => x.type === 'session.update');
    assert.equal(update.session.audio_format.encoding, 'pcm_s16le');
    assert.equal(update.session.audio_format.sample_rate, 16000);
    assert.equal(update.session.target_streaming_delay_ms, 480);
    assert.deepEqual(update.session.turn_detection, {});

    const pcm = Buffer.from([1, 0, 2, 0]).toString('base64');
    client.emit('message', Buffer.from(JSON.stringify({ type: 'audio', audio: pcm })));
    await waitFor(() => upstream.sent.some((x) => x.type === 'input_audio.append'), 'PCM append');
    assert.equal(upstream.sent.find((x) => x.type === 'input_audio.append').audio, pcm);

    for (const event of [
      { type: 'turn.start', time_s: 1.25 },
      { type: 'transcription.text.delta', text: ' Hello' },
      { type: 'turn.end', time_s: 2.5, end_reason: 'threshold' }
    ]) {
      upstream.emit('message', Buffer.from(JSON.stringify(event)));
      await waitFor(() => client.sent.some((x) => x.type === event.type), event.type);
    }
    const turn = client.sent.find((x) => x.type === 'turn.start');
    assert.equal(turn.time_s, 1.25);

    client.emit('message', Buffer.from(JSON.stringify({ type: 'stop' })));
    await waitFor(() => upstream.readyState === 3, 'upstream close');
    assert.equal(client.readyState, 3);
  } finally {
    app.server.closeAllConnections();
    await app.close();
  }

  console.log('realtime proxy tests: OK');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
