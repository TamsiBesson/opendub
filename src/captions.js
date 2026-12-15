// Analyse des sous-titres YouTube (json3, srv3/XML, WebVTT) et découpage en phrases à doubler.
// Fonctions pures : utilisables dans le navigateur et testables sous Node.
(function (root) {
  'use strict';

  function decodeEntities(s) {
    return s
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&quot;/g, '"')
      .replace(/&apos;|&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&');
  }

  const stripTags = (s) => decodeEntities(s.replace(/<[^>]+>/g, ''));

  function attr(attrs, name) {
    const m = new RegExp('\\b' + name + '="([\\d.]+)"').exec(attrs);
    return m ? parseFloat(m[1]) : 0;
  }

  // json3 : {events:[{tStartMs, dDurationMs, segs:[{utf8, tOffsetMs}]}]}
  function parseJson3(data) {
    const tokens = [];
    for (const ev of data.events || []) {
      if (!ev.segs) continue;
      const t0 = (ev.tStartMs || 0) / 1000;
      const dur = (ev.dDurationMs || 0) / 1000;
      const segs = ev.segs;
      for (let i = 0; i < segs.length; i++) {
        const text = segs[i].utf8 || '';
        if (!text.trim()) continue;
        const t = t0 + (segs[i].tOffsetMs || 0) / 1000;
        const next = i + 1 < segs.length ? t0 + (segs[i + 1].tOffsetMs || 0) / 1000 : t0 + dur;
        tokens.push({ t, end: Math.max(next, t + 0.05), text });
      }
    }
    return tokens.sort((a, b) => a.t - b.t);
  }

  // srv3 : <p t="ms" d="ms">texte ou <s t="offset">mot</s></p> ; ancien format : <text start="s" dur="s">
  function parseXml(text) {
    const tokens = [];
    const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
    let m;
    let found = false;
    while ((m = pRe.exec(text))) {
      found = true;
      const t0 = attr(m[1], 't') / 1000;
      const d = attr(m[1], 'd') / 1000;
      const words = [];
      const sRe = /<s\b([^>]*)>([\s\S]*?)<\/s>/g;
      let s;
      while ((s = sRe.exec(m[2]))) words.push({ off: attr(s[1], 't') / 1000, text: stripTags(s[2]) });
      if (words.length) {
        words.forEach((w, i) => {
          const t = t0 + w.off;
          const next = i + 1 < words.length ? t0 + words[i + 1].off : t0 + d;
          if (w.text.trim()) tokens.push({ t, end: Math.max(next, t + 0.05), text: w.text });
        });
      } else {
        const txt = stripTags(m[2]);
        if (txt.trim()) tokens.push({ t: t0, end: t0 + d, text: txt });
      }
    }
    if (!found) {
      const tRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
      while ((m = tRe.exec(text))) {
        const t = attr(m[1], 'start');
        const txt = stripTags(m[2]);
        if (txt.trim()) tokens.push({ t, end: t + attr(m[1], 'dur'), text: txt });
      }
    }
    return tokens.sort((a, b) => a.t - b.t);
  }

  function parseVtt(text) {
    const tokens = [];
    const toSec = (h, mi, s, ms) => (+(h || 0)) * 3600 + +mi * 60 + +s + +ms / 1000;
    const re = /(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})\s+-->\s+(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})[^\n]*\n([\s\S]*?)(?:\n\n|$)/g;
    let m;
    while ((m = re.exec(text))) {
      const txt = stripTags(m[9]).replace(/\n/g, ' ');
      if (txt.trim()) tokens.push({ t: toSec(m[1], m[2], m[3], m[4]), end: toSec(m[5], m[6], m[7], m[8]), text: txt });
    }
    return tokens;
  }

  function parseTimedText(text) {
    const s = (text || '').trim();
    if (!s) return [];
    if (s[0] === '{') return parseJson3(JSON.parse(s));
    if (s.startsWith('WEBVTT')) return parseVtt(s);
    if (s[0] === '<') return parseXml(s);
    throw new Error('Format de sous-titres inconnu');
  }

  // Retire les annotations du type [Music], [Applause] et normalise les espaces.
  const cleanText = (s) => s.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();

  // Regroupe les mots/lignes en phrases : coupure sur ponctuation finale, silence, durée ou longueur max.
  function segment(tokens, opts) {
    const o = Object.assign({ maxDur: 12, maxGap: 1.5, minDur: 1.2, maxWords: 45 }, opts || {});
    const out = [];
    let cur = null;
    let words = 0;
    const flush = () => {
      if (!cur) return;
      const text = cleanText(cur.parts.join(' '));
      if (text) out.push({ start: cur.start, end: cur.end, text });
      cur = null;
      words = 0;
    };
    for (const tk of tokens) {
      // les annotations seules ([Music]…) ne doivent pas ouvrir une phrase ni décaler son début
      const txt = cleanText(tk.text.replace(/\n/g, ' '));
      if (!txt) continue;
      if (cur && (tk.t - cur.end > o.maxGap || tk.t - cur.start > o.maxDur || words >= o.maxWords)) flush();
      if (!cur) cur = { start: tk.t, end: tk.end, parts: [] };
      cur.parts.push(txt);
      words += txt.split(/\s+/).length;
      cur.end = Math.max(cur.end, tk.end);
      if (/[.!?…]["')\]]?$/.test(txt) && cur.end - cur.start >= o.minDur) flush();
    }
    flush();
    out.forEach((s, i) => {
      s.id = i;
      // fin du créneau disponible pour la voix = début de la phrase suivante
      s.slotEnd = i + 1 < out.length ? Math.max(out[i + 1].start, s.start + 0.3) : s.end + 1.5;
    });
    return out;
  }

  const api = { parseTimedText, segment, cleanText, decodeEntities };
  root.OpenDubCaptions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
