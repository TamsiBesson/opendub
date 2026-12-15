// Service worker : appels aux API (traduction et voix) avec la clé de l'utilisateur, et cache local.
importScripts('defaults.js');

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  handle(msg)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
  return true; // réponse asynchrone
});

async function handle({ type, payload }) {
  switch (type) {
    case 'translate': return translate(payload);
    case 'tts': return tts(payload);
    case 'cacheGet': return idbGet('kv', payload.key);
    case 'cacheSet': return idbSet('kv', payload.key, payload.value);
    case 'clearCache': await idbClear('kv'); await idbClear('audio'); return true;
    case 'openOptions': chrome.runtime.openOptionsPage(); return true;
    default: throw new Error('Message inconnu : ' + type);
  }
}

// ---------- Cache IndexedDB ----------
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

async function fetchRetry(url, opts, tries = 3) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, opts);
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    last = new Error(`HTTP ${res.status} : ${body.slice(0, 300)}`);
    if (res.status === 429 || res.status >= 500) { await sleep(1000 * 2 ** i); continue; }
    throw last;
  }
  throw last;
}

// ---------- Traduction ----------
function systemPrompt(lang, glossary) {
  return [
    `Tu es un traducteur-adaptateur professionnel pour le doublage de cours vidéo techniques (IA, machine learning, mathématiques, programmation).`,
    `Tu reçois des segments de transcription en anglais, chacun avec un identifiant. Traduis chaque segment en ${lang}.`,
    `Règles :`,
    `- Traduction fidèle, précise et naturelle à l'oral : le texte sera lu par une voix de synthèse.`,
    `- Garde une longueur proche de l'original (idéalement pas plus de 10 % de caractères en plus) : la voix doit tenir dans le même temps.`,
    glossary.length ? `- Garde tels quels, en anglais, ces termes techniques : ${glossary.join(', ')}.` : '',
    `- Écris nombres, symboles et formules sous une forme prononçable (par exemple « x au carré », « sigma de i »).`,
    `- Un segment peut être une phrase incomplète : traduis-le tel quel, sans le compléter avec le suivant. Ne fusionne et ne découpe jamais les segments.`,
    `- Le champ "contexte_precedent" sert seulement à comprendre la suite : ne le traduis pas.`,
    `- Corrige discrètement les erreurs évidentes de transcription automatique.`,
    `Réponds uniquement avec un objet JSON de la forme {"t":[{"id":<id>,"x":"<traduction>"}]}, avec exactement un élément par segment reçu.`
  ].filter(Boolean).join('\n');
}

function parseJsonLoose(raw) {
  const s = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(s); } catch (_) {}
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (_) {} }
  const c = s.indexOf('['), d = s.lastIndexOf(']');
  if (c >= 0 && d > c) return JSON.parse(s.slice(c, d + 1));
  throw new Error('Réponse de traduction illisible (JSON attendu)');
}

async function translate({ settings: s, items, context }) {
  const lang = (self.OPENDUB_LANGS || {})[s.targetLang] || s.targetLang;
  const glossary = String(s.glossary || '').split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const system = systemPrompt(lang, glossary);
  const user = JSON.stringify({ contexte_precedent: context || [], segments: items });

  let raw;
  if (s.translateProvider === 'anthropic') raw = await callAnthropic(s, system, user);
  else if (s.translateProvider === 'openai') raw = await callOpenAI(s, system, user);
  else if (s.translateProvider === 'gemini') raw = await callGemini(s, system, user);
  else throw new Error('Fournisseur de traduction inconnu');

  const obj = parseJsonLoose(raw);
  const arr = Array.isArray(obj) ? obj : obj.t || obj.segments || [];
  const out = {};
  for (const e of arr) {
    if (e && e.id != null && typeof e.x === 'string' && e.x.trim()) out[e.id] = e.x.trim();
  }
  return out;
}

async function callAnthropic(s, system, user) {
  const res = await fetchRetry('https://api.anthropic.com/v1/messages', {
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
  const res = await fetchRetry(base + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.openaiKey },
    body: JSON.stringify({
      model: s.openaiModel,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_object' }
    })
  });
  const j = await res.json();
  return j.choices && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : '';
}

async function callGemini(s, system, user) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.geminiModel)}:generateContent`;
  const res = await fetchRetry(url, {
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

// ---------- Voix ----------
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
    res = await fetchRetry('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.openaiKey },
      body: JSON.stringify(body)
    });
  } else if (s.ttsProvider === 'elevenlabs') {
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.elevenVoiceId)}?output_format=mp3_44100_128`;
    res = await fetchRetry(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'audio/mpeg', 'xi-api-key': s.elevenKey },
      body: JSON.stringify({ text, model_id: s.elevenModel })
    });
  } else {
    throw new Error('Fournisseur de voix inconnu');
  }
  const out = { b64: abToB64(await res.arrayBuffer()), mime: 'audio/mpeg' };
  if (cacheKey) idbSet('audio', cacheKey, out).catch(() => {});
  return out;
}
