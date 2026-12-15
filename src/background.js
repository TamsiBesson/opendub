// Service worker: API calls (translation and voice) with the user's own key, plus a local cache.
importScripts('defaults.js');

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// First install: open the settings page so the user can paste a key right away.
chrome.runtime.onInstalled.addListener((d) => { if (d.reason === 'install') chrome.runtime.openOptionsPage(); });

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handle(msg)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true; // async response
});

async function handle({ type, payload }) {
  switch (type) {
    case 'translate': return translate(payload);
    case 'tts': return tts(payload);
    case 'cacheGet': return idbGet('kv', payload.key);
    case 'cacheSet': return idbSet('kv', payload.key, payload.value);
    case 'clearCache': await idbClear('kv'); await idbClear('audio'); return true;
    case 'openOptions': chrome.runtime.openOptionsPage(); return true;
    default: throw new Error('Unknown message: ' + type);
  }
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
  if (status === 401 || status === 403) text = `${label}: API key refused (HTTP ${status}). Check the key in the settings.`;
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
      await sleep(800 * 2 ** i);
      continue;
    }
    if (res.ok) return res;
    last = httpError(label, res.status, await res.text().catch(() => ''));
    if (res.status === 429 || res.status >= 500) { await sleep(1000 * 2 ** i); continue; }
    throw last;
  }
  throw last;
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
  if (s.ttsProvider === 'openai') {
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
  const out = { b64: abToB64(await res.arrayBuffer()), mime: 'audio/mpeg' };
  if (cacheKey) idbSet('audio', cacheKey, out).catch(() => {});
  return out;
}
