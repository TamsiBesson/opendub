# OpenDub

**Free and open-source** Chrome extension that live-dubs YouTube videos, including YouTube players embedded in other sites (Udacity, for example).

You bring your own API key: OpenDub has no server, no account and no subscription.

## How it works

1. **Captions:** the extension captures the caption track that the YouTube player downloads itself (manual captions first, auto-generated ones otherwise).
2. **Segmentation:** words are grouped into timed sentences (punctuation, pauses, 10 s max).
3. **Translation:** sentences are sent in batches of 30 to your LLM (Claude, OpenAI or any compatible API, Gemini), with surrounding context and a glossary of terms to keep in English.
4. **Voice:** each sentence is synthesized by OpenAI or ElevenLabs, 10 sentences ahead of playback.
5. **Progressive start:** translation begins where you are in the video and continues in the background, so dubbing starts after a few seconds even on long videos. If the next sentence is not ready, the video pauses briefly, like buffering.
6. **Sync:** each sentence plays at its timestamp. When it overruns its slot, the voice speeds up to ×1.3 without changing pitch. Pause, seeking and playback-rate changes are followed, and the original voice is turned down while dubbing.

Translations and voice clips are cached locally: rewatching a video costs nothing.

## Install (2 minutes)

1. Clone this repo or download it as a ZIP and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `opendub` folder.
4. Click the OpenDub icon in the toolbar: the settings page opens.

## Settings

- **Translation:** choose a provider and paste your key. For Claude, the default model is `claude-sonnet-5-5`. For OpenAI and Gemini, enter the exact model name.
- **Voice:**
  - *OpenAI*: `gpt-4o-mini-tts` by default (or any server exposing an OpenAI-style `/audio/speech` endpoint, including local ones, via the advanced options), which accepts style instructions (tone, pace); pick a voice (`coral`, `sage`, `ash`…).
  - *ElevenLabs*: the most natural voices; paste the ID of a voice from your library. The `eleven_multilingual_v2` model handles French and many other languages.
- **Glossary:** terms to leave in English (loss, embedding…).
- **Original voice volume:** 15% by default.

## Usage

Open a video, then click **Dub in French** (or your language) in the top-right corner of the player. Dubbing starts after a few seconds; a progress bar shows the translation of the rest of the video. Click **Stop dubbing** to go back to the original sound. The gear button opens the settings.

The settings page has a **Test translation** and a **Test voice** button to check your keys before watching anything.

## Cost (paid directly to your provider)

Orders of magnitude for **1 hour of lectures**:

- Speech runs at about 150 words/min, i.e. about 9,000 words and 51,000 characters in English. A French translation is roughly 15% longer, so about **60,000 characters** to synthesize.
- **Voice:** cost ≈ 0.06 × *P*, where *P* is your provider's price per million characters. If you are billed per minute of audio, count about 60 minutes.
- **Translation:** about 20,000 input tokens and 20,000 output tokens, i.e. 0.02 × *P_in* + 0.02 × *P_out* (prices per million tokens). This is usually negligible next to the voice.

Check your providers' current prices: they change often.

## Known limitations

- The video must have captions, even auto-generated ones. Without captions, OpenDub cannot do anything (no built-in speech recognition yet).
- OpenDub relies on undocumented internal functions of the YouTube player: a YouTube update can break it.
- Sync works sentence by sentence: a slight offset is normal when the translation is much longer than the original.
- API keys are stored in plain text in the extension's local storage, on your machine.

## Project structure

| File | Role |
|---|---|
| `manifest.json` | Extension manifest (Manifest V3) |
| `src/hook.js` | Runs in the YouTube page: captures captions, drives the player |
| `src/content.js` | Button, pipeline, voice prefetching |
| `src/captions.js` | Parses json3, srv3, legacy XML and WebVTT captions; splits them into sentences |
| `src/scheduler.js` | Voice-video sync |
| `src/background.js` | API calls, IndexedDB cache |
| `options.html`, `options.js` | Settings page |
| `tests/` | Unit tests (`node tests/captions.test.js`, `node tests/scheduler.test.js`) |
| `icons/` | Extension icons |
| `store/` | Chrome Web Store listing text and images |

## Privacy

OpenDub collects no data. See [PRIVACY.md](PRIVACY.md).

## License

MIT
