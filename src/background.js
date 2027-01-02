// Service worker: provider APIs, the loopback Mistral bridge, tab capture and a local cache.
importScripts('defaults.js', 'players.js');

const LIVE_TAB_KEY = 'opendubLiveTabId';
const playerRegistry = self.OpenDubPlayers.createPlayerRegistry();
let liveStarting = false;

// The toolbar action is the explicit user gesture required by tabCapture.
// In captions mode it toggles the player button; in tab mode it starts/stops capture.
chrome.action.onClicked.addListener((tab) => {
  onAction(tab).catch((err) => notifyLiveError(tab && tab.id, err));
});

chrome.runtime.onInstalled.addListener((d) => { if (d.reason === 'install') chrome.runtime.openOptionsPage(); });
chrome.tabs.onRemoved.addListener((tabId) => {
  playerRegistry.clearTab(tabId);
  stopLive(tabId, 'Tab closed', false).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true;
});

async function handle({ type, payload }, sender) {
  switch (type) {
    case 'translate': return translate(payload);
    case 'tts': return tts(payload);
    case 'serverHealth': return serverHealth(payload.settings);
    case 'cacheGet': return idbGet('kv', payload.key);
    case 'cacheSet': return idbSet('kv', payload.key, payload.value);
    case 'clearCache': await idbClear('kv'); await idbClear('audio'); return true;
    case 'openOptions': chrome.runtime.openOptionsPage(); return true;
    case 'registerPlayer': return registerPlayer(payload, sender);
    case 'stopLive': return stopLive(
      sender.tab && sender.tab.id,
      payload && payload.message != null ? payload.message : 'Dubbing stopped',
      !payload || payload.notify !== false
    );
    case 'offscreenAudioCommand': return offscreenAudioCommand(payload, sender);
    case 'offscreenRealtimeEvent': return forwardLiveEvent(sender, 'opendubRealtimeEvent', payload);
    case 'offscreenAudioEvent': return forwardLiveEvent(sender, 'opendubOffscreenAudioEvent', payload);
    default: throw new Error('Unknown message: ' + type);
  }
}

async function onAction(tab) {
  if (!tab || tab.id == null) return;
  const settings = await chrome.storage.local.get(self.OPENDUB_DEFAULTS);
  const activeSession = await getLiveSession();
  if (activeSession && activeSession.tabId === tab.id) {
    await stopLive(tab.id, 'Dubbing stopped');
    return;
  }
  if (settings.audioMode !== 'tab') {
    // Captions mode: address the preferred frame first (the playing one), then
    // fall back to the other registered frames of the tab. A frame can stop
    // responding between two heartbeats (navigation, embed swapped) while it
    // is still registered; trying its siblings avoids a dead toolbar button.
    const candidates = playerRegistry.ranked(tab.id);
    let delivered = false;
    for (const frame of candidates) {
      try {
        await sendTabMessage(tab.id, { type: 'opendubToolbar' }, frame.frameId);
        delivered = true;
        break;
      } catch (_) {}
    }
    if (!delivered) chrome.runtime.openOptionsPage();
    return;
  }
  if (activeSession) throw new Error('OpenDub is already capturing another tab. Stop that session first.');
  if (liveStarting) throw new Error('OpenDub is already starting on another tab.');
  liveStarting = true;
  try {
    const player = registeredPlayer(tab.id);
    if (!player) throw new Error('OpenDub does not detect a YouTube player on this tab. Reload the page and try again.');
    validateLocalSettings(settings);
    await ensureOffscreen();
    // Get the single-use stream ID late, while the toolbar click is still the active gesture.
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    await chrome.storage.session.set({
      [LIVE_TAB_KEY]: { tabId: tab.id, frameId: player.frameId }
    });
    await setLiveBadge(true);
    await sendTabMessage(tab.id, { type: 'opendubLiveStart', settings }, player.frameId);
    const ready = await sendOffscreen({ command: 'start', streamId, settings });
    await sendTabMessage(tab.id, {
      type: 'opendubLiveAnchor',
      captureStartedAt: ready.captureStartedAt,
      sessionId: ready.sessionId
    }, player.frameId);
  } catch (err) {
    await stopLive(tab.id, '');
    await closeOffscreenIfIdle();
    throw err;
  } finally {
    liveStarting = false;
  }
}

async function sendTabMessage(tabId, message, frameId) {
  const options = Number.isInteger(frameId) ? { frameId } : undefined;
  const res = await chrome.tabs.sendMessage(tabId, message, options);
  if (res && res.ok === false) throw new Error(res.error || 'The OpenDub player script rejected the command.');
  return res && res.data;
}

async function notifyLiveError(tabId, err) {
  if (tabId == null) return;
  const session = await getLiveSession();
  const player = session && session.tabId === tabId ? session : registeredPlayer(tabId);
  try {
    await sendTabMessage(tabId, {
      type: 'opendubLiveError',
      error: String((err && err.message) || err)
    }, player && player.frameId);
  } catch (_) {}
}

// Every registered frame of the tab is kept; the playing one is preferred
// when several YouTube embeds share a tab (e.g. a Udacity lesson page).
function registeredPlayer(tabId) {
  return playerRegistry.select(tabId);
}

async function registerPlayer(payload, sender) {
  if (!sender.tab || sender.tab.id == null || !Number.isInteger(sender.frameId)) return false;
  const tabId = sender.tab.id;
  const live = await getLiveSession();
  if (live && live.tabId === tabId && live.frameId !== sender.frameId) return false;
  return playerRegistry.register(tabId, sender.frameId, {
    videoId: payload && payload.videoId,
    playing: !!(payload && payload.playing)
  });
}

async function getLiveSession() {
  const value = await chrome.storage.session.get(LIVE_TAB_KEY);
  const session = value[LIVE_TAB_KEY];
  if (session == null) return null;
  if (typeof session === 'number') return { tabId: session, frameId: null };
  return { tabId: session.tabId, frameId: Number.isInteger(session.frameId) ? session.frameId : null };
}

async function getLiveTab() {
  const session = await getLiveSession();
  return session ? session.tabId : null;
}

async function stopLive(tabId, message, notify) {
  const session = await getLiveSession();
  if (!session || (tabId != null && session.tabId !== tabId)) return false;
  if (notify !== false) {
    try { await sendTabMessage(session.tabId, { type: 'opendubLiveStop', message }, session.frameId); } catch (_) {}
  }
  try { await sendOffscreen({ command: 'stop' }); } catch (_) {}
  await chrome.storage.session.remove(LIVE_TAB_KEY);
  await setLiveBadge(false);
  await closeOffscreenIfIdle();
  return true;
}

async function setLiveBadge(on) {
  if (on) {
    await chrome.action.setBadgeBackgroundColor({ color: '#c62828' });
    await chrome.action.setBadgeText({ text: 'LIVE' });
  } else await chrome.action.setBadgeText({ text: '' });
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: chrome.runtime.getURL('offscreen.html'),
    reasons: [chrome.offscreen.Reason.USER_MEDIA, chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: 'Capture the active tab at the user’s request and play dubbed audio outside the captured tab.'
  });
}

async function closeOffscreenIfIdle() {
  if ((await getLiveTab()) == null && (await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.closeDocument();
  }
}

function sendOffscreen(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'opendubOffscreenCommand', payload }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) return reject(new Error(err.message));
      if (!res || !res.ok) return reject(new Error((res && res.error) || 'The offscreen document did not respond.'));
      resolve(res.data || {});
    });
  });
}

function isOffscreenSender(sender) {
  return sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL('offscreen.html'));
}

async function forwardLiveEvent(sender, type, payload) {
  if (!isOffscreenSender(sender)) throw new Error('Unexpected event sender.');
  const session = await getLiveSession();
  if (!session) return false;
  await sendTabMessage(session.tabId, { type, payload }, session.frameId);
  return true;
}

async function offscreenAudioCommand(payload, sender) {
  const session = await getLiveSession();
  if (!session || !sender.tab || sender.tab.id !== session.tabId ||
      (session.frameId != null && sender.frameId !== session.frameId)) {
    throw new Error('No active OpenDub capture owns this audio command.');
  }
  return sendOffscreen({ command: 'audio', audio: payload });
}

// ---------- IndexedDB cache ----------
let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('opendub', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('kv');
        req.result.createObjectStore('audio');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
async function idbGet(store, key) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const q = d.transaction(store).objectStore(store).get(key);
    q.onsuccess = () => resolve(q.result === undefined ? null : q.result);
    q.onerror = () => reject(q.error);
  });
}
async function idbSet(store, key, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}
async function idbClear(store) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(store, 'readwrite');
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

// ---------- HTTP ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpError(label, status, body) {
  let msg = body || '';
  try {
    const j = JSON.parse(body);
    const e = j.error || j.detail || j;
    msg = (typeof e === 'string' ? e : e.message) || msg;
  } catch (_) {}
  msg = String(msg).replace(/\s+/g, ' ').slice(0, 200);
  let text;
  if (status === 401 || status === 403) {
    text = label === 'OpenDub local server'
      ? `${label}: token refused (HTTP ${status}). Check the OpenDub server token in the settings.`
      : `${label}: API key refused (HTTP ${status}). Check the key in the settings.`;
  }
  else if (status === 404) text = `${label}: not found (HTTP 404). Check the model name, the voice ID or the URL.`;
  else if (status === 429) text = `${label}: rate limit or quota reached (HTTP 429). ${msg}`;
  else text = `${label}: HTTP ${status}. ${msg}`;
  const err = new Error(text.trim());
  err.status = status;
  return err;
}

async function fetchRetry(label, url, opts, tries = 3) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    let res;
    try {
      res = await fetch(url, opts);
    } catch (_) {
      last = new Error(`${label}: network error, could not reach ${new URL(url).host}.`);
      if (i < tries - 1) await sleep(800 * 2 ** i);
      continue;
    }
    if (res.ok) return res;
    last = httpError(label, res.status, await res.text().catch(() => ''));
    if (res.status === 429 || res.status >= 500) {
      if (i < tries - 1) await sleep(1000 * 2 ** i);
      continue;
    }
    throw last;
  }
  throw last;
}

// ---------- Loopback Mistral server ----------
function localServerBase(settings) {
  const raw = String((settings && settings.mistralServerUrl) || 'http://127.0.0.1:8787');
  let url;
  try { url = new URL(raw); } catch (_) { throw new Error('The OpenDub server URL is invalid.'); }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(host)) {
    throw new Error('The OpenDub server must use HTTP on loopback (127.0.0.1 or localhost).');
  }
  return url.origin.replace(/\/+$/, '');
}

function validateLocalSettings(s) {
  localServerBase(s);
  if (!s.mistralServerToken) throw new Error('Add the OpenDub server token in the extension settings.');
  if (s.translateProvider !== 'mistral' || s.ttsProvider !== 'voxtral') {
    throw new Error('Tab-audio mode requires Mistral translation and the Voxtral voice, both through the local server.');
  }
}

async function serverFetch(settings, path, body, tries) {
  const base = localServerBase(settings);
  const token = String((settings && settings.mistralServerToken) || '');
  if (!token) throw new Error('Add the OpenDub server token in the extension settings.');
  const opts = {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetchRetry('OpenDub local server', base + path, opts, tries || 1);
  return res.json();
}

function serverHealth(settings) {
  return serverFetch(settings, '/health', undefined, 1);
}

// ---------- Translation ----------
function systemPrompt(lang, glossary) {
  return [
    `You are a professional translator and adapter for dubbing technical video courses (AI, machine learning, mathematics, programming).`,
    `You receive English transcript segments, each with an id. Translate every segment into ${lang}.`,
    `Rules:`,
    `- Faithful, precise translation that sounds natural when spoken: the text will be read aloud by a text-to-speech voice.`,
    `- Keep the length close to the original (ideally no more than 10% extra characters): the voice must fit in the same time.`,
    glossary.length ? `- Keep these technical terms in English, unchanged: ${glossary.join(', ')}.` : '',
    `- Write numbers, symbols and formulas in a speakable form (e.g. "x squared", "sum over i"), in ${lang}.`,
    `- A segment may be an incomplete sentence: translate it as is, without completing it with the next one. Never merge or split segments.`,
    `- The "previous_context" field is only there to help you understand what follows: do not translate it.`,
    `- Quietly fix obvious automatic-transcription errors.`,
    `Reply only with a JSON object of the form {"t":[{"id":<id>,"x":"<translation>"}]}, with exactly one item per segment received.`
  ].filter(Boolean).join('\n');
}

function parseJsonLoose(raw) {
  const s = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(s); } catch (_) {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (_) {} }
  const c = s.indexOf('['), d = s.lastIndexOf(']');
  if (c >= 0 && d > c) return JSON.parse(s.slice(c, d + 1));
  throw new Error('Unreadable translation response (JSON expected)');
}

async function translate({ settings: s, items, context }) {
  const lang = (self.OPENDUB_LANGS || {})[s.targetLang] || s.targetLang;
  const glossary = String(s.glossary || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  if (s.translateProvider === 'mistral') {
    const result = await serverFetch(s, '/api/translate', {
      items,
      context: context || [],
      glossary,
      model: s.mistralModel,
      sourceLang: s.sourceLang,
      targetLang: s.targetLang
    });
    return result.translations || {};
  }
  const system = systemPrompt(lang, glossary);
  const user = JSON.stringify({ previous_context: context || [], segments: items });

  let raw;
  if (s.translateProvider === 'anthropic') raw = await callAnthropic(s, system, user);
  else if (s.translateProvider === 'openai') raw = await callOpenAI(s, system, user);
  else if (s.translateProvider === 'gemini') raw = await callGemini(s, system, user);
  else throw new Error('Unknown translation provider');

  const obj = parseJsonLoose(raw);
  const arr = Array.isArray(obj) ? obj : obj.t || obj.segments || [];
  if (!Array.isArray(arr)) throw new Error('Unreadable translation response (list of segments expected)');
  const out = {};
  for (const e of arr) {
    if (e && e.id != null && typeof e.x === 'string' && e.x.trim()) out[e.id] = e.x.trim();
  }
  return out;
}

async function callAnthropic(s, system, user) {
  const res = await fetchRetry('Anthropic', 'https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': s.anthropicKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: s.anthropicModel,
      max_tokens: 8000,
      system,
      messages: [{ role: 'user', content: user }]
    })
  });
  const j = await res.json();
  return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
}

async function callOpenAI(s, system, user) {
  const base = (s.openaiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const call = (json) => fetchRetry('Translation API', base + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.openaiKey },
    body: JSON.stringify(Object.assign({
      model: s.openaiModel,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    }, json ? { response_format: { type: 'json_object' } } : {}))
  });
  let res;
  try {
    res = await call(true);
  } catch (err) {
    // some OpenAI-compatible servers do not support response_format
    if (err.status === 400 || err.status === 422) res = await call(false); else throw err;
  }
  const j = await res.json();
  return j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : '';
}

async function callGemini(s, system, user) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`;
  const res = await fetchRetry('Gemini', url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': s.geminiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { responseMimeType: 'application/json' }
    })
  });
  const j = await res.json();
  const parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
  return parts.map((p) => p.text || '').join('');
}

// ---------- Voice ----------
function abToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function tts({ settings: s, text, cacheKey }) {
  if (cacheKey) {
    const hit = await idbGet('audio', cacheKey);
    if (hit) return hit;
  }
  let res;
  let direct = null;
  if (s.ttsProvider === 'voxtral') {
    direct = await serverFetch(s, '/api/tts', {
      text,
      model: s.voxtralModel,
      voiceId: s.voxtralVoiceId,
      language: s.targetLang
    });
  } else if (s.ttsProvider === 'openai') {
    const body = { model: s.openaiTtsModel, voice: s.openaiVoice, input: text, response_format: 'mp3' };
    if (/gpt-4o/.test(s.openaiTtsModel) && s.ttsInstructions) body.instructions = s.ttsInstructions;
    const base = (s.openaiTtsBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
    res = await fetchRetry('Voice API', base + '/audio/speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.openaiKey },
      body: JSON.stringify(body)
    });
  } else if (s.ttsProvider === 'elevenlabs') {
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.elevenVoiceId)}?output_format=mp3_44100_128`;
    res = await fetchRetry('ElevenLabs', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'audio/mpeg', 'xi-api-key': s.elevenKey },
      body: JSON.stringify({ text, model_id: s.elevenModel })
    });
  } else {
    throw new Error('Unknown voice provider');
  }
  const out = direct || { b64: abToB64(await res.arrayBuffer()), mime: 'audio/mpeg' };
  if (!out.b64 || !out.mime) throw new Error('The voice provider returned no audio data.');
  if (cacheKey) idbSet('audio', cacheKey, out).catch(() => {});
  return out;
}
