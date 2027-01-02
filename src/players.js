// Per-tab registry of embedded YouTube player frames.
// Several embeds can share one tab (for example a course page with several
// YouTube iframes). The background script keeps every registered frame and
// selects the playing one instead of remembering a single frameId per tab.
// Pure logic: usable in the service worker and testable under Node.
(function (root) {
  'use strict';

  const STALE_MS = 15000;

  function createPlayerRegistry() {
    const tabs = new Map(); // tabId -> Map(frameId -> info)

    function tabFrames(tabId) {
      let frames = tabs.get(tabId);
      if (!frames) {
        frames = new Map();
        tabs.set(tabId, frames);
      }
      return frames;
    }

    return {
      // Heartbeat from a content script. `info.playing` marks the frame the
      // viewer is actually watching; other frames stay registered as fallbacks.
      register(tabId, frameId, info, now) {
        if (!Number.isInteger(tabId) || !Number.isInteger(frameId)) return false;
        const at = typeof now === 'number' ? now : Date.now();
        tabFrames(tabId).set(frameId, {
          frameId,
          videoId: (info && info.videoId) || null,
          playing: !!(info && info.playing),
          at
        });
        return true;
      },

      clearTab(tabId) {
        return tabs.delete(tabId);
      },

      // Drops stale heartbeats (a frame navigated away or its script stopped).
      frames(tabId, now) {
        const t = typeof now === 'number' ? now : Date.now();
        const frames = tabs.get(tabId);
        if (!frames) return [];
        const fresh = [];
        for (const [frameId, info] of frames) {
          if (t - info.at > STALE_MS) { frames.delete(frameId); continue; }
          fresh.push(info);
        }
        if (!frames.size) tabs.delete(tabId);
        return fresh;
      },

      // All fresh frames of the tab, ordered by preference: the playing frame(s)
      // first (most recent heartbeat first), then the remaining frames by recency.
      // Lets a caller fall back to the next frame when the preferred one no
      // longer responds (e.g. it navigated away between two heartbeats).
      ranked(tabId, now) {
        const list = this.frames(tabId, now);
        const score = (p) => (p.playing ? 1e15 : 0) + p.at;
        return list.slice().sort((a, b) => score(b) - score(a));
      },

      // The frame to address toolbar and live commands to: the playing frame if
      // one is known, otherwise the most recent heartbeat.
      select(tabId, now) {
        const list = this.frames(tabId, now);
        if (!list.length) return null;
        const playing = list.filter((p) => p.playing);
        const pool = playing.length ? playing : list;
        return pool.reduce((a, b) => (b.at >= a.at ? b : a));
      }
    };
  }

  const api = { createPlayerRegistry, STALE_MS };
  root.OpenDubPlayers = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
