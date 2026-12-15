(() => {
  'use strict';
  const D = self.OPENDUB_DEFAULTS;
  const form = document.getElementById('form');
  const msg = document.getElementById('msg');
  const NUMERIC = new Set(['duckVolume', 'maxSpeedup', 'prefetch']);

  const say = (text) => { msg.textContent = text; setTimeout(() => { if (msg.textContent === text) msg.textContent = ''; }, 4000); };

  function refreshGroups() {
    for (const sel of form.querySelectorAll('select[data-switch]')) {
      const group = sel.dataset.switch;
      for (const el of form.querySelectorAll(`.provider[data-group="${group}"]`)) {
        el.classList.toggle('show', el.dataset.value === sel.value);
      }
    }
  }

  // Les deux champs "openaiKey" (traduction et voix) restent synchronisés.
  form.addEventListener('input', (e) => {
    if (e.target.name === 'openaiKey') {
      for (const el of form.querySelectorAll('[name="openaiKey"]')) if (el !== e.target) el.value = e.target.value;
    }
  });
  form.addEventListener('change', refreshGroups);

  async function load() {
    const s = await chrome.storage.local.get(D);
    for (const [k, v] of Object.entries(s)) {
      for (const el of form.querySelectorAll(`[name="${k}"]`)) el.value = v;
    }
    refreshGroups();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = {};
    for (const k of Object.keys(D)) {
      const el = form.querySelector(`[name="${k}"]`);
      if (!el) continue;
      out[k] = NUMERIC.has(k) ? Number(el.value) : el.value.trim();
    }
    // Un endpoint compatible OpenAI hors api.openai.com demande une autorisation d'accès explicite.
    if (out.translateProvider === 'openai' && out.openaiBase) {
      try {
        const origin = new URL(out.openaiBase).origin;
        if (origin !== 'https://api.openai.com') {
          const ok = await chrome.permissions.request({ origins: [origin + '/*'] });
          if (!ok) return say('Autorisation refusée pour ' + origin);
        }
      } catch (_) {
        return say('URL de base invalide');
      }
    }
    await chrome.storage.local.set(out);
    say('Réglages enregistrés ✔');
  });

  document.getElementById('clear').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'clearCache' }, (res) => say(res && res.ok ? 'Cache vidé ✔' : 'Erreur : ' + (res && res.error)));
  });

  load();
})();
