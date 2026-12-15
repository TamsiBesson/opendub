// Default settings, shared by the service worker, the content script and the options page.
self.OPENDUB_DEFAULTS = {
  // Languages
  sourceLang: 'en',
  targetLang: 'fr',

  // Translation: 'anthropic' | 'openai' | 'gemini'
  translateProvider: 'anthropic',
  anthropicKey: '',
  anthropicModel: 'claude-sonnet-5-5',
  openaiKey: '',
  openaiBase: 'https://api.openai.com/v1', // any OpenAI-compatible endpoint (OpenRouter, Mistral, local server…)
  openaiModel: '',
  geminiKey: '',
  geminiModel: '',

  // Voice: 'openai' | 'elevenlabs'
  ttsProvider: 'openai',
  openaiTtsModel: 'gpt-4o-mini-tts',
  openaiVoice: 'coral',
  ttsInstructions: 'Speak naturally, with the calm and clear tone of a teacher explaining a concept.',
  elevenKey: '',
  elevenVoiceId: '',
  elevenModel: 'eleven_multilingual_v2',

  // Terms kept in English in the translation
  glossary: 'loss, embedding, encoder, decoder, batch, epoch, dataset, token, transformer, attention, fine-tuning, overfitting, prompt',

  // Playback
  duckVolume: 15,   // volume of the original voice while dubbing (0-100)
  maxSpeedup: 1.3,  // max voice speed-up to fit the timing (pitch preserved)
  prefetch: 10      // number of sentences synthesized ahead of time
};

self.OPENDUB_LANGS = {
  fr: 'French',
  en: 'English',
  es: 'Spanish',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese'
};
