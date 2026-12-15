// Réglages par défaut, partagés par le service worker, le content script et la page d'options.
self.OPENDUB_DEFAULTS = {
  // Langues
  sourceLang: 'en',
  targetLang: 'fr',

  // Traduction : 'anthropic' | 'openai' | 'gemini'
  translateProvider: 'anthropic',
  anthropicKey: '',
  anthropicModel: 'claude-sonnet-5-5',
  openaiKey: '',
  openaiBase: 'https://api.openai.com/v1', // tout endpoint compatible OpenAI (OpenRouter, Mistral, serveur local…)
  openaiModel: '',
  geminiKey: '',
  geminiModel: '',

  // Voix : 'openai' | 'elevenlabs'
  ttsProvider: 'openai',
  openaiTtsModel: 'gpt-4o-mini-tts',
  openaiVoice: 'coral',
  ttsInstructions: "Parle en français naturel, avec le ton calme et clair d'un professeur qui explique.",
  elevenKey: '',
  elevenVoiceId: '',
  elevenModel: 'eleven_multilingual_v2',

  // Termes gardés en anglais dans la traduction
  glossary: 'loss, embedding, encoder, decoder, batch, epoch, dataset, token, transformer, attention, fine-tuning, overfitting, prompt',

  // Lecture
  duckVolume: 15,   // volume de la voix originale pendant le doublage (0-100)
  maxSpeedup: 1.3,  // accélération max de la voix pour tenir dans le timing (hauteur préservée)
  prefetch: 10      // nombre de phrases synthétisées à l'avance
};

self.OPENDUB_LANGS = {
  fr: 'français',
  en: 'anglais',
  es: 'espagnol',
  de: 'allemand',
  it: 'italien',
  pt: 'portugais'
};
