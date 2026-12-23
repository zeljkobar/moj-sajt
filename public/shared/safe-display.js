'use strict';

// Separate text, URL and legacy inline callback contexts. This helper never
// accepts markup. HTML structures are built by the page's fixed templates.
(() => {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const text = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
  const argument = value => String(value ?? '').replace(/[^a-zA-Z0-9_.-]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const number = value => Number.isFinite(Number(value)) ? String(Number(value)) : '0';
  function url(value) {
    const raw = String(value ?? '').trim();
    if (!raw || /[\u0000-\u001f\\\u007f]/.test(raw)) return '#';
    try {
      const parsed = new URL(raw, location.href);
      if (!['https:', 'http:', 'mailto:', 'tel:'].includes(parsed.protocol)) return '#';
      if (parsed.username || parsed.password) return '#';
      return text(raw);
    } catch { return '#'; }
  }
  if (!Object.hasOwn(globalThis, 'SummaDisplay')) {
    Object.defineProperty(globalThis, 'SummaDisplay', { value: Object.freeze({ text, argument, number, url }) });
  }
})();
