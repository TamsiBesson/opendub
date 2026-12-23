// Default settings, shared by the service worker, the content script and the options page.
self.OPENDUB_DEFAULTS = {
  // Languages
  sourceLang: 'en',
  targetLang: 'fr',

  // Input: 'captions' is the stable path; 'tab' is the experimental Voxtral path.
  audioMode: 'captions',

  // Translation: 'mistral' uses the loopback OpenDub server so the Mistral key stays server-side.
  // Existing providers remain available for backwards compatibility.
  translateProvider: 'mistral',
  mistralModel: 'mistral-5-flash',
  mistralServerUrl: 'http://127.0.0.1:8787',
  mistralServerToken: '',
  anthropicKey: '',
  anthropicModel: 'claude-sonnet-5-5',
  openaiKey: '',
  openaiBase: 'https://api.openai.com/v1', // any OpenAI-compatible endpoint (OpenRouter, Mistral, local server…)
  openaiModel: '',
  geminiKey: '',
  geminiModel: '',

  // Voice: 'voxtral' uses Voxtral Mini TTS 3.1 through the same loopback server.
  ttsProvider: 'voxtral',
  voxtralModel: 'voxtral-mini-tts-3-1',
  voxtralVoiceId: 'voice_592', // Marie, French preset; test the voice with the 3.1 model.
  openaiTtsBase: 'https://api.openai.com/v1', // any endpoint exposing /audio/speech (e.g. a local TTS server)
  openaiTtsModel: 'gpt-4o-mini-tts',
  openaiVoice: 'coral',
  ttsInstructions: 'Speak naturally, with the calm and clear tone of a teacher explaining a concept.',
  elevenKey: '',
  elevenVoiceId: '',
  elevenModel: 'eleven_multilingual_v2',

  // Experimental tab-audio pipeline. The delay is a deliberate dubbing lag, not a promise of lip sync.
  realtimeModel: 'voxtral-mini-transcribe-realtime-3-1',
  realtimeDelayMs: 480,
  liveDelayMs: 4000,
  liveCloseDelayMs: 900,
  captureSampleRate: 16000,

  // Terms kept in English in the translation
  glossary: 'loss, embedding, encoder, decoder, batch, epoch, dataset, token, transformer, attention, fine-tuning, overfitting, prompt',

  // Playback
  duckVolume: 15,   // volume of the original voice while dubbing (0-100)
  maxSpeedup: 1.3,  // max voice speed-up to fit the timing (pitch preserved)
  prefetch: 10      // number of sentences synthesized ahead of time
};

self.OPENDUB_LANGS = {
  fr: 'French', en: 'English', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese',
  nl: 'Dutch', pl: 'Polish', tr: 'Turkish', ar: 'Arabic', hi: 'Hindi', ja: 'Japanese', ko: 'Korean', zh: 'Chinese'
};

// Short sentences used by the "Test voice" button on the settings page.
self.OPENDUB_SAMPLES = {
  fr: 'Bonjour ! Voici la voix qui doublera vos vidéos.',
  es: '¡Hola! Esta es la voz que doblará tus vídeos.',
  de: 'Hallo! Mit dieser Stimme werden deine Videos synchronisiert.',
  it: 'Ciao! Questa è la voce che doppierà i tuoi video.',
  pt: 'Olá! Esta é a voz que vai dublar os seus vídeos.',
  en: 'Hello! This is the voice that will dub your videos.'
};
