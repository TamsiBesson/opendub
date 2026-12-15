# OpenDub privacy policy

_Last updated: December 15, 2026_

OpenDub is an open-source Chrome extension. It has **no server** of its own, and its developer **collects no data** about you.

## What is stored on your device

- **Your settings**, including the API keys you enter, are saved in the extension's local storage (`chrome.storage.local`) on your computer.
- **Cached translations and voice clips** are saved in the extension's local database (IndexedDB) on your computer, so that rewatching a video does not call the APIs again.

This data never leaves your device, except as described below. You can delete the cache at any time with the **Clear cache** button on the settings page. Uninstalling the extension deletes everything.

## What is sent to third parties, and when

Only when you click the **Dub** button on a video player (or a **Test** button on the settings page):

1. The **caption text** of that video is sent to the translation provider you selected (Anthropic, OpenAI or the OpenAI-compatible endpoint you configured, or Google Gemini), together with your API key for that provider.
2. The **translated text** is sent to the voice provider you selected (OpenAI or ElevenLabs), together with your API key for that provider, which returns the synthesized audio.

These requests go directly from your browser to those providers. Their own privacy policies and terms apply to the data they receive.

## What OpenDub does not do

- No analytics, tracking, advertising or telemetry.
- No sale or transfer of your data to anyone, other than the providers you chose, for the sole purpose described above.
- No use of your data for any purpose unrelated to dubbing the video you asked for, and no use for creditworthiness or lending purposes.

## Contact

Questions or concerns: open an issue at https://github.com/TamsiBesson/opendub/issues
