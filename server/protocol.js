'use strict';

const crypto = require('node:crypto');

const TRANSLATION_MODELS = new Set(['mistral-5-flash', 'mistral-5-nano', 'mistral-small-latest']);
const TTS_MODELS = new Set(['voxtral-mini-tts-3-1']);
const REALTIME_MODELS = new Set(['voxtral-mini-transcribe-realtime-3-1']);
const LANGUAGE_NAMES = { fr: 'French', en: 'English', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', pl: 'Polish', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', ja: 'Japanese', ko: 'Korean', zh: 'Chinese' };

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function cleanText(value, maxLength) {
  if (typeof value !== 'string') throw new Error('Text must be a string.');
  const text = value.trim();
  if (!text || text.length > maxLength) throw new Error(`Text must contain 1 to ${maxLength} characters.`);
  return text;
}

function languageCode(value, fallback) {
  const code = String(value || fallback || 'en').toLowerCase();
  if (!/^[a-z]{2,3}$/.test(code)) throw new Error('Invalid language code.');
  return code;
}

function systemPrompt(lang, glossary) {
  const language = LANGUAGE_NAMES[lang] || lang;
  const terms = Array.isArray(glossary) ? glossary.filter((x) => typeof x === 'string' && x.trim()).slice(0, 50) : [];
  return [
    'You are a professional translator and adapter for dubbing technical video courses (AI, machine learning, mathematics, programming).',
    `You receive transcript segments, each with an id. Translate every segment into ${language}.`,
    'Rules:',
    '- Faithful, precise translation that sounds natural when spoken: the text will be read aloud by a text-to-speech voice.',
    '- Keep the length close to the original (ideally no more than 10% extra characters): the voice must fit in the same time.',
    terms.length ? `- Keep these technical terms in English, unchanged: ${terms.join(', ')}.` : '',
    `- Write numbers, symbols and formulas in a speakable form (e.g. "x squared", "sum over i"), in ${language}.`,
    '- A segment may be an incomplete sentence: translate it as is, without completing it with the next one. Never merge or split segments.',
    '- The "previous_context" field is only there to help you understand what follows: do not translate it.',
    '- Quietly fix obvious automatic-transcription errors.',
    'Reply only with a JSON object of the form {"t":[{"id":<id>,"x":"<translation>"}]}, with exactly one item per segment received.'
  ].filter(Boolean).join('\n');
}

function parseJsonLoose(raw) {
  const source = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(source); } catch (_) {}
  const a = source.indexOf('{');
  const b = source.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(source.slice(a, b + 1)); } catch (_) {}
  }
  const c = source.indexOf('[');
  const d = source.lastIndexOf(']');
  if (c >= 0 && d > c) return JSON.parse(source.slice(c, d + 1));
  throw new Error('Unreadable translation response (JSON expected).');
}

function translationsFromResponse(raw, items) {
  const parsed = parseJsonLoose(raw);
  const list = Array.isArray(parsed) ? parsed : (parsed.t || parsed.segments || []);
  if (!Array.isArray(list)) throw new Error('Unreadable translation response (list expected).');
  const out = {};
  for (const entry of list) {
    if (entry && entry.id != null && typeof entry.x === 'string' && entry.x.trim()) out[String(entry.id)] = entry.x.trim();
  }
  for (const item of items) {
    if (!out[String(item.id)]) throw new Error(`Translation missing for segment ${item.id}.`);
  }
  return out;
}

function validateTranslate(body) {
  if (!body || !Array.isArray(body.items) || !body.items.length || body.items.length > 60) {
    throw new Error('items must contain between 1 and 60 segments.');
  }
  const items = body.items.map((item, index) => ({
    id: item && item.id != null ? String(item.id) : String(index),
    text: cleanText(item && item.text, 20000)
  }));
  const context = Array.isArray(body.context) ? body.context.slice(-20).map((x) => cleanText(x, 20000)) : [];
  const glossary = Array.isArray(body.glossary) ? body.glossary.slice(0, 50).map((x) => cleanText(x, 200)) : [];
  const model = String(body.model || 'mistral-5-flash');
  if (!TRANSLATION_MODELS.has(model)) throw new Error('This local server only allows the configured Mistral translation models.');
  return {
    items,
    context,
    glossary,
    model,
    sourceLang: languageCode(body.sourceLang, 'en'),
    targetLang: languageCode(body.targetLang, 'fr')
  };
}

function validateTts(body) {
  if (!body) throw new Error('Invalid TTS request.');
  const model = String(body.model || 'voxtral-mini-tts-3-1');
  if (!TTS_MODELS.has(model)) throw new Error('This local server only allows voxtral-mini-tts-3-1.');
  const voiceId = String(body.voiceId || 'voice_592');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(voiceId)) throw new Error('Invalid voice ID.');
  return {
    model,
    voiceId,
    text: cleanText(body.text, 20000),
    language: languageCode(body.language, 'fr')
  };
}

function validateRealtimeStart(body) {
  if (!body) throw new Error('Invalid realtime start request.');
  const model = String(body.model || 'voxtral-mini-transcribe-realtime-3-1');
  if (!REALTIME_MODELS.has(model)) throw new Error('This local server only allows voxtral-mini-transcribe-realtime-3-1.');
  const sampleRate = Number(body.sampleRate || 16000);
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) throw new Error('Invalid audio sample rate.');
  const delay = Number(body.targetStreamingDelayMs || 480);
  if ((delay < 80 || delay > 1200 || delay % 80 !== 0) && delay !== 2400) throw new Error('Invalid realtime streaming delay.');
  const contextBias = Array.isArray(body.contextBias) ? body.contextBias.slice(0, 20).map((x) => cleanText(x, 200)) : [];
  return {
    model,
    session: {
      audio_format: { encoding: 'pcm_s16le', sample_rate: sampleRate },
      target_streaming_delay_ms: delay,
      language: languageCode(body.sourceLang, 'en'),
      context_bias: contextBias,
      // Turn events carry time_s. Realtime diarization segments have null timestamps and are not used for sync.
      turn_detection: {}
    }
  };
}

function validateAudioMessage(body) {
  if (!body || typeof body.audio !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.audio)) {
    throw new Error('Invalid PCM audio chunk.');
  }
  if (body.audio.length > 200000) throw new Error('PCM audio chunk is too large.');
  const bytes = Buffer.from(body.audio, 'base64');
  if (!bytes.length || bytes.length % 2 !== 0) throw new Error('PCM audio must be non-empty 16-bit data.');
  return body.audio;
}

module.exports = {
  TRANSLATION_MODELS,
  TTS_MODELS,
  REALTIME_MODELS,
  safeEqual,
  systemPrompt,
  parseJsonLoose,
  translationsFromResponse,
  validateTranslate,
  validateTts,
  validateRealtimeStart,
  validateAudioMessage
};
