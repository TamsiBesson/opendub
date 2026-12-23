'use strict';

// Loopback-only bridge between the Chrome extension and the Mistral API.
// The browser receives a separate OpenDub token; MISTRAL_API_KEY never leaves this process.
const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocket, WebSocketServer } = require('ws');
const P = require('./protocol');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const OPEN = 1;

function allowedOrigin(origin) {
  return /^chrome-extension:\/\/[a-z0-9]+$/i.test(origin || '') ||
    /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin || '');
}

function createOpenDubServer(options) {
  const opts = options || {};
  const generatedToken = !opts.token && !process.env.OPENDUB_SERVER_TOKEN;
  const token = opts.token || process.env.OPENDUB_SERVER_TOKEN || crypto.randomBytes(32).toString('hex');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    throw new Error('OPENDUB_SERVER_TOKEN must be 16–128 URL-safe characters.');
  }
  const apiKey = opts.apiKey != null ? opts.apiKey : (process.env.MISTRAL_API_KEY || '');
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const WebSocketClass = opts.WebSocketClass || WebSocket;
  const baseUrl = String(opts.baseUrl || process.env.MISTRAL_BASE_URL || 'https://api.mistral.ai').replace(/\/+$/, '');
  const logger = opts.logger || console;
  const watermarking = opts.watermarking != null ? opts.watermarking : process.env.OPENDUB_WATERMARK !== 'false';
  const clients = new Set();
  const upstreams = new Set();

  function setCors(req, res) {
    const origin = req.headers.origin || '';
    if (allowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }

  function sendJson(res, status, value) {
    if (res.headersSent) return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(value));
  }

  function authorized(req) {
    const header = String(req.headers.authorization || '');
    return header.startsWith('Bearer ') && P.safeEqual(header.slice(7), token);
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      let settled = false;
      const chunks = [];
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      req.on('data', (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > 1000000) {
          fail(new Error('JSON request is too large.'));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (settled) return;
        settled = true;
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
        catch (_) { reject(new Error('Invalid JSON request.')); }
      });
      req.on('error', fail);
    });
  }

  async function mistralPost(path, body) {
    if (!apiKey) throw new Error('MISTRAL_API_KEY is not configured on the OpenDub server.');
    if (typeof fetchImpl !== 'function') throw new Error('This Node.js runtime does not provide fetch.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      const response = await fetchImpl(baseUrl + path, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      const text = await response.text();
      if (!response.ok) {
        let detail = '';
        try {
          const error = JSON.parse(text);
          detail = String((error.error && error.error.message) || error.message || '').replace(/\s+/g, ' ').slice(0, 300);
        } catch (_) {}
        throw new Error(`Mistral API returned HTTP ${response.status}${detail ? ': ' + detail : ''}.`);
      }
      try { return JSON.parse(text); }
      catch (_) { throw new Error('Mistral API returned an unreadable response.'); }
    } catch (err) {
      if (err && /^Mistral API|^MISTRAL_API_KEY/.test(err.message || '')) throw err;
      if (err && err.name === 'AbortError') throw new Error('Mistral API request timed out.');
      throw new Error('Could not reach the Mistral API.');
    } finally {
      clearTimeout(timer);
    }
  }

  async function handleHttp(req, res) {
    setCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        service: 'opendub-local',
        mistralConfigured: Boolean(apiKey),
        authorized: authorized(req),
        realtimeModel: 'voxtral-mini-transcribe-realtime-3-1',
        ttsModel: 'voxtral-mini-tts-3-1'
      });
      return;
    }
    if (!authorized(req)) {
      sendJson(res, 401, { error: 'Invalid or missing OpenDub server token.' });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/translate') {
      const input = P.validateTranslate(await readJson(req));
      const user = JSON.stringify({ previous_context: input.context, segments: input.items });
      const data = await mistralPost('/v1/chat/completions', {
        model: input.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: P.systemPrompt(input.targetLang, input.glossary) },
          { role: 'user', content: user }
        ]
      });
      const message = data.choices && data.choices[0] && data.choices[0].message;
      const raw = message && Array.isArray(message.content)
        ? message.content.map((part) => part.text || '').join('')
        : message && message.content;
      const translations = P.translationsFromResponse(raw, input.items);
      sendJson(res, 200, { translations });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/tts') {
      const input = P.validateTts(await readJson(req));
      const data = await mistralPost('/v1/audio/speech', {
        model: input.model,
        input: input.text,
        voice_id: input.voiceId,
        language: input.language,
        response_format: 'mp3',
        watermarking
      });
      const audio = data.audio_data || data.audioData;
      if (typeof audio !== 'string' || !audio) throw new Error('Mistral TTS returned no audio data.');
      sendJson(res, 200, { b64: audio, mime: 'audio/mpeg' });
      return;
    }
    if (url.pathname === '/api/realtime') {
      sendJson(res, 426, { error: 'Use a WebSocket connection for /api/realtime.' });
      return;
    }
    sendJson(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer((req, res) => {
    handleHttp(req, res).catch((err) => {
      sendJson(res, 400, { error: String((err && err.message) || err).slice(0, 500) });
    });
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1000000,
    // The second offered subprotocol carries the local token; only the non-secret one is selected.
    handleProtocols: () => 'opendub'
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const protocols = String(req.headers['sec-websocket-protocol'] || '').split(',').map((x) => x.trim()).filter(Boolean);
      if (url.pathname !== '/api/realtime' || protocols[0] !== 'opendub' || !P.safeEqual(protocols[1], token)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        clients.add(ws);
        handleRealtime(ws);
      });
    } catch (_) {
      socket.destroy();
    }
  });

  function handleRealtime(ws) {
    let upstream = null;
    let ready = false;
    let started = false;
    let ended = false;
    let endRequested = false;
    let pending = [];

    const send = (value) => {
      if (ws.readyState === OPEN) ws.send(JSON.stringify(value));
    };
    const sendError = (message) => send({ type: 'error', error: { message: String(message).slice(0, 500) } });
    const sendUpstream = (value) => {
      if (upstream && upstream.readyState === OPEN) upstream.send(JSON.stringify(value));
    };
    const flushPending = () => {
      const queue = pending;
      pending = [];
      for (const audio of queue) sendUpstream({ type: 'input_audio.append', audio });
      if (endRequested) sendUpstream({ type: 'input_audio.end' });
    };
    const closeUpstream = () => {
      if (!upstream) return;
      const current = upstream;
      upstream = null;
      upstreams.delete(current);
      try { current.close(); } catch (_) {}
    };

    const connectUpstream = (config) => {
      const wsBase = baseUrl.replace(/^http/i, 'ws');
      const url = `${wsBase}/v1/audio/transcriptions/realtime?model=${encodeURIComponent(config.model)}`;
      const socket = new WebSocketClass(url, [], { headers: { authorization: `Bearer ${apiKey}` } });
      upstream = socket;
      upstreams.add(socket);
      socket.on('message', (data) => {
        let event;
        try { event = JSON.parse(data.toString()); }
        catch (_) { sendError('Mistral realtime returned an unreadable event.'); return; }
        if (event.type === 'session.created') {
          sendUpstream({ type: 'session.update', session: config.session });
          return;
        }
        if (event.type === 'session.updated') {
          ready = true;
          send({ type: 'ready', session: event.session });
          flushPending();
          return;
        }
        if (event.type === 'transcription.text.delta' || event.type === 'transcription.segment' ||
            event.type === 'transcription.done' || event.type === 'transcription.flush_done' ||
            event.type === 'error' || String(event.type || '').startsWith('turn.')) {
          send(event);
          if (event.type === 'error') closeUpstream();
        }
      });
      socket.on('error', () => sendError('Could not connect to the Mistral realtime API.'));
      socket.on('close', () => {
        upstreams.delete(socket);
        if (upstream === socket) upstream = null;
        ready = false;
        if (!ended) send({ type: 'closed' });
      });
    };

    ws.on('message', (data) => {
      let message;
      try { message = JSON.parse(data.toString()); }
      catch (_) { sendError('Invalid realtime message.'); return; }
      try {
        if (message.type === 'start') {
          if (started) throw new Error('Realtime session already started.');
          started = true;
          const config = P.validateRealtimeStart(message);
          if (!apiKey) throw new Error('MISTRAL_API_KEY is not configured on the OpenDub server.');
          connectUpstream(config);
        } else if (message.type === 'audio') {
          if (!started) throw new Error('Start the realtime session before sending audio.');
          const audio = P.validateAudioMessage(message);
          if (ready) sendUpstream({ type: 'input_audio.append', audio });
          else {
            pending.push(audio);
            if (pending.length > 30) throw new Error('Realtime setup is taking too long; audio queue overflow.');
          }
        } else if (message.type === 'flush') {
          if (ready) sendUpstream({ type: 'input_audio.flush_now' });
        } else if (message.type === 'end') {
          endRequested = true;
          if (ready) sendUpstream({ type: 'input_audio.end' });
        } else if (message.type === 'stop') {
          ended = true;
          closeUpstream();
          ws.close();
        } else {
          throw new Error('Unknown realtime message.');
        }
      } catch (err) {
        sendError((err && err.message) || err);
      }
    });
    ws.on('close', () => {
      clients.delete(ws);
      ended = true;
      closeUpstream();
    });
    ws.on('error', () => {
      clients.delete(ws);
      closeUpstream();
    });
  }

  async function listen(port, host) {
    const bindHost = host || '127.0.0.1';
    if (!LOOPBACK_HOSTS.has(bindHost)) throw new Error('OpenDub refuses to listen on a non-loopback interface.');
    const bindPort = port == null ? 8787 : Number(port);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(bindPort, bindHost, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    return server.address();
  }

  async function close() {
    for (const ws of clients) { try { ws.close(); } catch (_) {} }
    for (const socket of upstreams) { try { socket.close(); } catch (_) {} }
    clients.clear();
    upstreams.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, wss, token, generatedToken, listen, close };
}

async function start() {
  const app = createOpenDubServer();
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '127.0.0.1';
  const address = await app.listen(port, host);
  const actualPort = address && address.port ? address.port : port;
  console.log(`OpenDub local server: http://${host}:${actualPort}`);
  if (app.generatedToken) console.log(`OpenDub token (copy into the extension settings): ${app.token}`);
  console.log(`Mistral API key configured: ${Boolean(process.env.MISTRAL_API_KEY)}`);
}

if (require.main === module) {
  start().catch((err) => {
    console.error(String((err && err.message) || err));
    process.exitCode = 1;
  });
}

module.exports = { createOpenDubServer, start, allowedOrigin };
