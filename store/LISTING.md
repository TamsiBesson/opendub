# Chrome Web Store listing

## Name
OpenDub — Live AI video dubbing

## Summary (from manifest, max 132 characters)
Live AI dubbing for YouTube videos: captions translated by your own LLM, read aloud by a natural voice. Bring your own API key.

## Category
Education

## Language
English

## Description
Watch any lecture or talk in your own language.

OpenDub adds a "Dub" button to YouTube video players, including YouTube players embedded in other websites such as online course platforms. One click and the video is dubbed live:

• The video's captions are translated by the language model you choose: Claude (Anthropic), OpenAI or any OpenAI-compatible API, or Google Gemini.
• Each sentence is read aloud by a natural text-to-speech voice (OpenAI or ElevenLabs), in sync with the video.
• Dubbing starts within seconds, even on long videos: the rest is translated in the background.
• Pause, seeking and playback speed are followed automatically. The original voice is turned down while dubbing.
• A glossary keeps technical terms (loss, embedding, batch…) in English if you want.
• Translations and voice clips are cached on your computer: rewatching a video costs nothing.

Bring your own API key
OpenDub has no server, no account and no subscription. You use your own API keys and pay your providers directly, at their usual rates. Your keys stay in your browser.

Requirements
• The video must have captions (manual or auto-generated).
• An API key for a translation provider, and one for a voice provider (a single OpenAI key covers both).

Open source (MIT): https://github.com/TamsiBesson/opendub

## Privacy policy URL
https://github.com/TamsiBesson/opendub/blob/main/PRIVACY.md

## Homepage / support URL
https://github.com/TamsiBesson/opendub

## Single purpose
Dub videos played in YouTube players into another language, by translating their captions with the user's chosen language model and reading the translation aloud with a text-to-speech voice, in sync with the video.

## Permission justifications
- **storage:** saves the user's settings (providers, models, voice, API keys) locally in the browser.
- **unlimitedStorage:** caches translations and synthesized audio locally, so rewatching a video does not call the paid APIs again. Audio clips can exceed the default storage quota.
- **Host permissions (api.anthropic.com, api.openai.com, generativelanguage.googleapis.com, api.elevenlabs.io):** send the caption text to the translation provider, and the translated text to the voice provider, that the user selected, with the user's own API key.
- **Optional host permissions (https://*/*, http://localhost/*, http://127.0.0.1/*):** requested only if the user enters a custom OpenAI-compatible endpoint (remote or a local model server) in the settings, and only for that endpoint's origin.
- **Content scripts on youtube.com and youtube-nocookie.com:** add the dub button to the player, read the caption track the player loads, and play the dubbed audio in sync with the video.
- **Remote code:** none. All code is included in the package.

## Data usage disclosure
- Website content: caption text of the current video, sent to the user-selected translation provider when the user clicks the Dub button.
- Authentication information: the user's own API keys, stored locally and sent only to the matching provider.
- Certifications: data is not sold to third parties; not used or transferred for purposes unrelated to the item's single purpose; not used to determine creditworthiness or for lending purposes.

## Assets
- Store icon: `store/store-icon-128.png`
- Screenshots (1280x800): `store/screenshot-1-hero.png` to `store/screenshot-5-your-keys.png`
- Small promo tile (440x280): `store/small-promo-440x280.png`
- Marquee promo tile (1400x560): `store/marquee-1400x560.png`
