// PDF text is drawn left-to-right with no bidi engine, so
// RTL text must be shaped and converted from logical to
// visual order before drawing. Shaping is
// arabic-persian-reshaper (presentation forms, lam-alef
// ligatures); reordering and bracket mirroring are bidi-js
// (UAX #9). Both are vendored alongside this file and loaded
// lazily with the other PDF libraries. The result displays
// correctly; PDF text extraction returns visual order.
(() => {
  const bidi = window.bidi_js();
  window.bidiVisualOrder = (text) => {
    const input = String(text);
    if (!/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/.test(input)) return input;
    const shaped = window.ArabicShaper.convertArabic(input);
    return bidi.getReorderedString(shaped, bidi.getEmbeddingLevels(shaped));
  };
})();
