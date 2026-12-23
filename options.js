(() => {
  'use strict';
  const D = self.OPENDUB_DEFAULTS;
  const LANGS = self.OPENDUB_LANGS;
  const SAMPLES = self.OPENDUB_SAMPLES;
  const form = document.getElementById('form');
  const msg = document.getElementById('msg');
  const NUMERIC = new Set([
    'duckVolume', 'maxSpeedup', 'prefetch',
    'realtimeDelayMs', 'liveDelayMs', 'liveCloseDelayMs', 'captureSampleRate'
  ]);
  const $ = (id) => document.getElementById(id);

  // language list
  for (const [code, name] of Object.entries(LANGS)) {
    const o = document.createElement('option');
    o.value = code;
    o.textContent = name;
    $('targetLang').appendChild(o);
  }

  function say(el, text, kind) {
    el.textContent = text;
    el.className = (el.id === 'msg' ? '' : 'result ') + (kind || '');
  }

  function refreshGroups() {
    for (const sel of form.querySelectorAll('select[data-switch]')) {
      for (const el of form.querySelectorAll(`.provider[data-group="${sel.dataset.switch}"]`)) {
        el.classList.toggle('show', el.dataset.value === sel.value);
      }
    }
  }

  // Current values of the form, saved or not.
  function read() {
    const out = {};
    for (const k of Object.keys(D)) {
      const all = form.querySelectorAll(`[name="${k}"]`);
      if (!all.length) continue;
      // a field shown twice (the OpenAI key): take the visible one
      const el = Array.from(all).find((e) => e.offsetParent !== null) || all[0];
      out[k] = NUMERIC.has(k) ? Number(el.value) : el.value.trim();
    }
    return Object.assign({}, D, out);
  }

  // A custom API address needs the user's permission to be reached.
  async function ensureAccess(s) {
    const urls = [];
    if (s.translateProvider === 'openai') urls.push(s.openaiBase);
    if (s.ttsProvider === 'openai') urls.push(s.openaiTtsBase);
    const origins = [];
    for (const u of urls) {
      let origin;
      try { origin = new URL(u).origin; } catch (_) { throw new Error('This API address is not a valid URL: ' + u); }
      if (origin !== 'https://api.openai.com') origins.push(origin + '/*');
    }
    if (origins.length && !(await chrome.permissions.request({ origins }))) {
      throw new Error('Permission to reach ' + origins.join(', ') + ' was refused.');
    }
  }

  const bg = (type, payload) =>
    new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type, payload }, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (res && res.ok) resolve(res.data); else reject(new Error((res && res.error) || 'No response'));
      });
    });

  async function withButton(btn, out, busyText, fn) {
    btn.disabled = true;
    say(out, busyText, '');
    try { await fn(); } catch (err) { say(out, err.message, 'err'); }
    btn.disabled = false;
  }

  // keep the two OpenAI key fields in sync
  form.addEventListener('input', (e) => {
    if (e.target.name === 'openaiKey') {
      for (const el of form.querySelectorAll('[name="openaiKey"]')) if (el !== e.target) el.value = e.target.value;
    }
    say(msg, 'Unsaved changes', '');
  });
  form.addEventListener('change', refreshGroups);

  for (const b of form.querySelectorAll('[data-reveal]')) {
    b.addEventListener('click', () => {
      const input = b.parentElement.querySelector('input');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.textContent = show ? 'Hide' : 'Show';
    });
  }

  $('testServer').addEventListener('click', () => withButton($('testServer'), $('serverResult'), 'Checking the loopback server…', async () => {
    const s = read();
    const res = await bg('serverHealth', { settings: s });
    if (!res.authorized) throw new Error('The server is reachable, but it rejected this OpenDub token.');
    if (!res.mistralConfigured) throw new Error('The server is reachable, but MISTRAL_API_KEY is not configured.');
    say($('serverResult'), '✓ Server, token and Mistral key are ready', 'ok');
  }));

  $('testTr').addEventListener('click', () => withButton($('testTr'), $('trResult'), 'Translating a test sentence…', async () => {
    const s = read();
    await ensureAccess(s);
    const res = await bg('translate', { settings: s, items: [{ id: 0, text: 'Welcome! In this lesson, we will train a small model.' }], context: [] });
    if (!res[0]) throw new Error('The model answered, but not in the expected format. Try another model.');
    say($('trResult'), '✓ ' + res[0], 'ok');
  }));

  $('testTts').addEventListener('click', () => withButton($('testTts'), $('ttsResult'), 'Generating a voice sample…', async () => {
    const s = read();
    await ensureAccess(s);
    const r = await bg('tts', { settings: s, text: SAMPLES[s.targetLang] || SAMPLES.en });
    await new Audio(`data:${r.mime};base64,${r.b64}`).play();
    say($('ttsResult'), '✓ Playing the sample', 'ok');
  }));

  $('clear').addEventListener('click', () => withButton($('clear'), $('clearResult'), 'Clearing…', async () => {
    await bg('clearCache');
    say($('clearResult'), '✓ Cleared', 'ok');
  }));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const s = read();
      if (s.audioMode === 'tab' && (s.translateProvider !== 'mistral' || s.ttsProvider !== 'voxtral')) {
        throw new Error('Tab-audio mode requires Mistral translation and Voxtral voice.');
      }
      if ((s.audioMode === 'tab' || s.translateProvider === 'mistral' || s.ttsProvider === 'voxtral') && !s.mistralServerToken) {
        throw new Error('Copy the OpenDub server token into the Mistral loopback server section.');
      }
      await ensureAccess(s);
      await chrome.storage.local.set(s);
      say(msg, s.audioMode === 'tab' ? '✓ Saved. Play the video, then click the OpenDub toolbar icon.' : '✓ Saved. Open a video and click “Dub” on the player.', 'ok');
    } catch (err) {
      say(msg, err.message, 'err');
    }
  });

  chrome.storage.local.get(D).then((s) => {
    for (const [k, v] of Object.entries(s)) {
      for (const el of form.querySelectorAll(`[name="${k}"]`)) el.value = v;
    }
    refreshGroups();
  });
})();
