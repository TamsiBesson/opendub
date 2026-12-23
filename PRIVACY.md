# OpenDub privacy

_Last updated: December 23, 2026_

OpenDub is an open-source Chrome extension with an optional **user-run loopback server**. Its developer collects no analytics or account data.

## Stored on your device

- Settings, including direct-provider API keys and the separate OpenDub server token, are saved in plain text in `chrome.storage.local`.
- Cached translations and voice clips are saved in IndexedDB.
- The active capture tab and frame are kept in `chrome.storage.session` so the service worker can route events and stop cleanly.

Use **Clear saved translations and voices** to delete cached content. Uninstalling the extension removes its extension storage. The Node.js server does not intentionally write transcripts or audio to disk.

## Direct-provider mode

When you explicitly use Anthropic, OpenAI-compatible, Gemini, OpenAI TTS or ElevenLabs, the selected text and your provider key are sent from the browser to that provider. The provider's own terms and privacy policy apply.

## Mistral loopback mode

When you explicitly test or use Mistral/Voxtral features:

1. Chrome sends requests to your loopback OpenDub server with the separate OpenDub token.
2. The server adds `MISTRAL_API_KEY`, which is read from the server environment and is not stored in the extension.
3. Caption text or captured tab audio, transcripts and translation text are sent to Mistral for the requested operation.
4. Translated text is sent to Voxtral TTS and generated audio returns through the loopback server.

The server binds only to loopback by default and refuses non-loopback listening. Do not expose it publicly without a new security review. If no OpenDub token is configured, the server prints an ephemeral random token; setting `OPENDUB_SERVER_TOKEN` keeps a stable token across restarts.

TTS watermarking is enabled by default (`OPENDUB_WATERMARK` unless set to `false`). Mistral describes the resulting audio watermark and, for MP3/WAV/FLAC, Content Credentials in its speech-generation documentation.

## Tab-audio capture

Tab-audio mode starts only after you click the OpenDub toolbar icon. It captures audio from the **whole tab**, reinjects the original audio at the selected volume and plays dubbed audio outside the captured tab to avoid feedback. Pause, seek, rate changes, ads, navigation and tab closure stop the prototype session.

OpenDub does not bypass DRM, authentication, paywalls or other access controls. Only capture content you are authorized to access and process.

## What OpenDub does not do

- No analytics, advertising, tracking or telemetry.
- No sale of your data.
- No intentional transcript/audio database on the loopback server.
- No background paid API calls from the daily evolution task.

Questions or concerns: open an issue at https://github.com/TamsiBesson/opendub/issues
