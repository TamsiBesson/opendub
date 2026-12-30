# OpenDub vision and evolution rules

## Target experience

Open a course, choose French, and hear a natural dubbed voice with the smallest practical delay. The project optimizes for comprehension first, then synchronization, then voice similarity. It does not promise lip sync.

## Two deliberately separate paths

### 1. Timed captions: the reliable baseline

`captions -> segmentation -> translation -> TTS prefetch/cache -> sentence scheduler`

Use this path first on YouTube. It has deterministic source timestamps and avoids speech-recognition latency. Keep it working while the experimental path evolves.

### 2. Tab audio: the experimental live path

`toolbar gesture -> tabCapture -> offscreen PCM -> loopback bridge -> Voxtral Realtime -> turn buffer -> translation -> Voxtral TTS -> approximate scheduler`

The extension is the robust capture mechanism for arbitrary tab audio. A future player adapter may use `captureStream()` or Web Audio where the player and origin permit it, but a content script is not a universal solution.

The loopback server exists so a long-lived Mistral API key is not embedded in Chrome. It must remain loopback-only until a separate security review designs remote authentication, transport protection, quotas and abuse controls.

## Timing contract

- Turn events carry `time_s` relative to the captured audio stream.
- Text deltas carry no timestamps and final words can arrive after `turn.end`.
- Realtime diarization segment timestamps are null and are not a synchronization source.
- Mapping to video time is approximate and needs calibration for capture latency, processing time and playback rate.
- Pause, seek, rate change, ads and navigation stop the current experimental session instead of silently producing incorrect alignment.
- Offline audio translation without usable timestamps is not a substitute for this live pipeline.

## Platform adapters

The current player integration is YouTube-specific (`/api/timedtext`, `#movie_player`, MAIN-world hook). It already has embedded-frame paths: `all_frames: true`, `/embed/` URL recognition and `frameId` command routing. Udemy, Coursera, native or custom-wrapped Udacity players and arbitrary HTML5 players need a separate adapter for:

1. player/video discovery;
2. captions or audio capture;
3. play/pause/seek/rate state;
4. original-volume control;
5. cleanup on navigation.

Reuse translation, TTS, the loopback protocol and scheduling logic rather than copying the YouTube hook.

**Udacity uses YouTube players according to Tamsi.** For genuine YouTube iframes, reuse and validate the existing integration instead of writing a native Udacity adapter. Real-world injection, caption capture, UI placement and active-frame selection remain unverified, especially when several embeds share one tab. The background script keeps every registered frame per tab and prefers the playing one; this selection is simulated-tested only. See [the Udacity brief](UDACITY.md) for the validation plan and boundaries.

## Daily evolution rules

Each daily run chooses **one small, reversible increment**. It must inspect the current repository and open PRs before editing, because earlier runs may have changed the state.

Allowed work includes focused source edits, tests, documentation and a dated branch with a draft PR.

Not allowed without a new explicit user request:

- pushing directly to `main`;
- merging a PR or marking it ready for review;
- deploying, publishing, releasing or deleting resources;
- changing account, billing, connector or permission settings;
- reading, printing or committing secrets;
- making paid or unbudgeted Mistral API calls;
- bypassing DRM, access controls or platform terms;
- broad refactors unrelated to the selected increment.

Every run runs the available tests and reports: the increment, files changed, test results, remaining validation and links to the branch/PR. If the state is ambiguous or tests require unavailable services, it stops with a concise report instead of guessing.

## Suggested order after the 0.3 draft

1. Install in Chrome and test the captions path with explicit, small API calls.
2. Verify the selected French preset with Voxtral Mini TTS 3.1.
3. Test toolbar capture, original-audio reinjection and feedback prevention on a short non-DRM video.
4. Measure realtime first-text latency, turn-close latency, translation/TTS latency and total dub lag.
5. Calibrate the audio-to-video anchor and define seek/pause behavior from measurements.
6. Validate Udacity’s embedded YouTube iframes and active-frame selection; add a native Udacity adapter only if a lesson uses a custom wrapper or non-YouTube player.
7. Consider streaming TTS and parallel turn processing only after correctness and cost controls are demonstrated.
