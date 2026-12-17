// Runs in the page's MAIN world at document_start.
// Page CSS can't reach inside web components (shadow DOM), so this adds one shared stylesheet
// to every shadow root — open or closed — and keeps it there. blur.js sends the CSS text via a
// DOM event (strings cross between the extension's isolated world and the page).
(() => {
  if (window.__jpdShadowLoaded) return;
  window.__jpdShadowLoaded = true;

  const SHADOW_EVENT = "jpd-blur-shadow-css";
  const SHADOW_HELLO = "jpd-blur-shadow-hello";
  const sheet = new CSSStyleSheet();

  const desc = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "adoptedStyleSheets");
  const getSheets = (sr) => desc.get.call(sr);
  const setSheets = (sr, list) => desc.set.call(sr, list);

  const adopt = (sr) => {
    try {
      const cur = getSheets(sr);
      if (!cur.includes(sheet)) setSheets(sr, [...cur, sheet]);
    } catch {}
  };

  // New shadow roots
  const attachShadow = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const sr = attachShadow.call(this, init);
    adopt(sr);
    return sr;
  };

  // Frameworks (e.g. Lit) replace adoptedStyleSheets wholesale; keep ours at the end
  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", {
    ...desc,
    set(list) {
      const next = [...list].filter((s) => s !== sheet);
      next.push(sheet);
      setSheets(this, next);
    },
  });

  // Declarative shadow DOM (<template shadowrootmode="open">) doesn't go through attachShadow
  const adoptDeclarative = () => {
    for (const el of document.querySelectorAll("*")) if (el.shadowRoot) adopt(el.shadowRoot);
  };
  document.addEventListener("DOMContentLoaded", adoptDeclarative, { once: true });

  document.addEventListener(SHADOW_EVENT, (e) => {
    try { sheet.replaceSync(typeof e.detail === "string" ? e.detail : ""); } catch {}
  });
  document.dispatchEvent(new CustomEvent(SHADOW_HELLO));
})();
