# OpenDub

**Free and open-source** Chrome extension for live French dubbing of YouTube courses, including embedded YouTube players.

OpenDub 0.3 has two input paths:

| Mode | Pipeline | Status |
|---|---|---|
| **Timed captions** | YouTube captions → sentence segmentation → Mistral translation → Voxtral Mini TTS 3.1 → timed scheduler | Stable path; the existing prefetch/cache design is retained |
| **Tab audio (experimental)** | Explicit toolbar gesture → `chrome.tabCapture` → offscreen PCM → loopback server → Voxtral Realtime 3.1 → turn translation → Voxtral TTS → approximate live scheduler | New prototype; real Chrome and API validation still required |

Anthropic, OpenAI-compatible and Gemini translation, and OpenAI/ElevenLabs voices, remain available for the captions path.

> **Scope of this draft:** player discovery and controls are YouTube-specific, including genuine embedded YouTube iframes. Udemy, Coursera, native or custom-wrapped Udacity players and generic HTML5 players still need an adapter. This is not yet a universal player dubber.

**Udacity target clarified by Tamsi:** the course players are YouTube players. For genuine YouTube iframes, reuse the existing `all_frames`, `/embed/` and `frameId` paths instead of building a native Udacity adapter. Real Udacity validation is still required, especially for UI placement, caption capture and selection when several embeds share one tab; see [the Udacity brief](docs/UDACITY.md).

## Why an extension for player audio?

A content script alone cannot reliably capture arbitrary tab audio. Some same-origin HTML5 players can expose audio through `captureStream()` or Web Audio, but this is player- and origin-dependent. `chrome.tabCapture` is the robust Chrome route for an arbitrary tab, and it requires an explicit extension invocation.

The tradeoffs are important:

- the **whole tab** is captured, not only the video element;
- the user must click the OpenDub toolbar icon;
- local tab audio is normally muted during capture, so the offscreen document reinjects the original audio at the configured ducking volume;
- dubbed audio plays in the offscreen document, outside the captured tab, to prevent OpenDub from transcribing its own output;
- DRM and access controls are not bypassed.

See [the vision and roadmap](docs/VISION.md) for the player-adapter plan beyond YouTube.

## Setup

Requirements: **Node.js 22+**, **Chrome 116+**, and a Mistral API key with access to the Voxtral 3.1 Public Preview models.

### 1. Start the loopback server

```bash
npm install
export MISTRAL_API_KEY='your-mistral-key'
# Optional but recommended: keep the same OpenDub token across restarts.
export OPENDUB_SERVER_TOKEN='a-long-random-url-safe-token'
npm start
```

The server listens on `127.0.0.1:8787` by default and refuses non-loopback binding. If `OPENDUB_SERVER_TOKEN` is unset, it generates and prints an ephemeral token. Copy that token into the extension settings. Do not expose this server to a network or a public URL.

The Mistral API key remains in the server process. Chrome receives only the separate OpenDub token.

### 2. Load the extension

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select this project directory.
3. Open OpenDub settings with the player gear, then choose **Test local server**. This checks the server, token and presence of the Mistral key without making a paid inference request.

### 3. Choose a mode

#### Timed captions (recommended first test)

1. Keep **Input mode → Timed captions (stable)**.
2. Select **Mistral via the loopback server** for translation and **Voxtral Mini TTS 3.1** for voice.
3. Use **Test translation** and **Test voice** if you want to make small, explicit paid API calls.
4. Play a YouTube video and click **Dub in French** on the player. The toolbar icon also toggles this mode.

The default French preset is Marie, `voice_592`. It must be tested specifically with `voxtral-mini-tts-3-1`; preset compatibility is not assumed.

#### Tab audio (experimental)

1. Select **Tab audio + Voxtral Realtime (experimental)**.
2. Keep Mistral translation and Voxtral voice selected.
3. Start video playback, then click the **OpenDub toolbar icon**. A content-button click is deliberately not used to obtain the capture stream ID.
4. Click the toolbar icon again to stop.

Pause, seeking, playback-rate changes, ads, navigation and tab closure stop the live session rather than allowing the timing map to become invalid. Restart after the video is playing again.

## How the live path works

1. The service worker obtains a single-use stream ID after the toolbar gesture.
2. An offscreen document consumes it with `getUserMedia()`, downmixes to mono and converts/resamples audio to 16-bit PCM (16 kHz by default).
3. The loopback server proxies the audio to `voxtral-mini-transcribe-realtime-3-1` and keeps the Mistral key server-side.
4. `turn.start` / `turn.end` timestamps are mapped approximately onto the video timeline. Text deltas have no timestamps; the buffer waits after `turn.end` for late words.
5. Completed turns are translated with `mistral-5-flash`, split into speakable chunks and synthesized with `voxtral-mini-tts-3-1`.
6. Only ready clips are appended to the scheduler. The target lag is configurable, but translation and synthesis can make the actual lag longer.

Realtime diarization segments are not used for synchronization: their documented `start` and `end` values are null. Turn events carry `time_s` relative to the audio stream, not the video clock.

## Cost outlook

Voxtral 3.1 launched on December 21, 2026 as a **Public Preview**. Example list prices at that release:

- Realtime transcription: `$0.008/min`, about **$0.48 per audio hour**.
- Voxtral Mini TTS: `$13/million characters`; at the README's earlier estimate of 60,000 French characters per course hour, about **$0.78 per course hour**.
- Realtime transcription + TTS: roughly **$1.26 per hour**, excluding translation and any included API allowance.

Captions mode does not incur realtime transcription. Check current pricing, preview terms and your included usage before running a course. The daily evolution task is forbidden from making unbudgeted API calls.

References: [Voxtral 3.1 release](https://docs.mistral.ai/resources/release-notes/2026-12-21-voxtral-3-1-audio-family), [realtime transcription](https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-in-realtime), [turn detection](https://docs.mistral.ai/studio/audio/speech-to-text/turn-detection), [speech generation](https://docs.mistral.ai/studio/audio/text-to-speech/generate-speech), [voices](https://docs.mistral.ai/studio/audio/text-to-speech/voices).

## Security and privacy

- `MISTRAL_API_KEY` is read only by the local Node.js server.
- `OPENDUB_SERVER_TOKEN` and any direct-provider keys are stored in plain text in `chrome.storage.local`, as in the earlier prototype.
- HTTP and WebSocket server routes require the OpenDub token, except the limited health endpoint. Model allowlists and request-size limits are enforced.
- The server binds only to loopback. Keep it that way; a public deployment needs a new auth and transport review.
- Tab audio, transcripts and translated text are sent to Mistral when you explicitly use the corresponding features.
- TTS watermarking is enabled by default. Set `OPENDUB_WATERMARK=false` only if you deliberately want unmarked generated speech.

See [PRIVACY.md](PRIVACY.md).

## Tests and validation

```bash
npm test
```

The suites cover caption parsing, scheduling, live-turn buffering, PCM conversion/resampling, request validation, HTTP routes with a mocked Mistral client, and the realtime proxy with mocked WebSockets.

**Not yet validated:** installation in Chrome, actual `tabCapture` behavior, offscreen audio routing, a real Voxtral 3.1 session, Marie with TTS 3.1, end-to-end synchronization, and real API cost/latency. This branch is a draft prototype, not a claim of working end-to-end dubbing.

## Project structure

| File | Role |
|---|---|
| `manifest.json` | Manifest V3, Chrome 116+, capture/offscreen permissions |
| `src/hook.js` | YouTube MAIN-world caption capture and player controls |
| `src/content.js` | Player UI, captions pipeline and experimental live controller |
| `src/captions.js` | Caption parsing and sentence segmentation |
| `src/live.js` | Pure turn, timing and PCM helpers |
| `src/scheduler.js` | Voice-video synchronization |
| `src/offscreen-audio.js` | Scheduler facade for offscreen playback |
| `src/background.js` | Provider APIs, capture lifecycle, frame routing and IndexedDB cache |
| `offscreen.html`, `offscreen.js` | Tab-audio capture, original-audio reinjection and dub playback |
| `server/` | Loopback-only Mistral HTTP/WebSocket bridge |
| `options.html`, `options.js` | Settings and connection tests |
| `docs/VISION.md` | Target architecture, non-goals and daily increment rules |
| `tests/` | Unit and mocked integration tests |

## License

MIT
