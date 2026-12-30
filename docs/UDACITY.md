# Udacity embedded YouTube brief

Status: **YouTube embeds reported by Tamsi; existing iframe paths require real-world validation**.

## What changed

Tamsi clarified that the Udacity course players are YouTube players. For genuine YouTube iframes, OpenDub should reuse its YouTube integration rather than implement a native Udacity player adapter.

This conclusion applies only when the frame itself is a YouTube player. A custom Udacity wrapper, a proxied player URL or a native HTML5 player would require a separate, narrowly scoped adapter after inspecting sanitized page evidence.

## Existing draft paths

- `manifest.json` injects both YouTube content-script entries with `all_frames: true` and matches `youtube.com` and `youtube-nocookie.com`.
- `src/content.js` accepts `/embed/` URLs and renders the player UI inside the matching frame.
- `src/background.js` keeps every registered frame of a tab (`src/players.js` registry) and addresses toolbar, live-session and audio commands to the selected frame: the playing frame when one is known, otherwise the most recent heartbeat.

These are useful implementation paths, not evidence that Udacity already works end to end.

## Validation plan

1. Open a short, authorized Udacity lesson in Chrome with the unpacked draft.
2. Confirm that the player frame URL is a genuine `youtube.com/embed/...` or `youtube-nocookie.com/embed/...` URL. If it is a custom wrapper or proxy, stop and inspect a sanitized DOM extract instead of broadening permissions blindly.
3. Confirm that the OpenDub UI appears in the intended iframe and that toolbar commands reach that same `frameId`.
4. Test the timed-caption path first, with explicit small API calls. Then test pause, seek, rate changes and navigation.
5. Only afterwards test experimental tab audio. `tabCapture` captures the whole Udacity tab, including other audible page content, and synchronization remains approximate.
6. Test pages with several simultaneous embeds. The background script keeps every registered frame and prefers the playing one: each frame sends a heartbeat every ~5 s plus an immediate update on its video's `play`/`pause`/`ended` events (event-driven selection, simulated-tested only). Real multi-frame behavior on Udacity, autoplaying embeds and heartbeat staleness still need Chrome validation.

## Public Udacity documentation

Udacity describes English subtitles through the classroom player’s **CC** control and a transcript below the player: [subtitles](https://support.udacity.com/hc/en-us/articles/207992273-How-do-I-access-subtitles), [video transcripts](https://support.udacity.com/hc/en-us/articles/29297750937485-Video-Transcripts). These pages do not establish whether a particular lesson uses a YouTube iframe, a native track or an accessible timed-text API. For a genuine YouTube embed, the existing YouTube caption path remains the first choice.

## Boundaries

- Do not collect passwords, cookies, authentication tokens or other credentials.
- Do not bypass DRM, access controls or platform terms.
- Do not claim Udacity support until the actual iframe, caption path, frame routing and player controls have been tested in Chrome.