// Blurs images & videos on every page. State lives in chrome.storage.local ("blur").
// - Alt+B (chrome.commands, handled in background.js) toggles blur on/off.
// - Holding Ctrl while hovering an element shows it unblurred.
// - Sites in the safe list (state.safeSites) are never blurred.
// - Text written in selected languages (state.textLangs) is ALWAYS blurred: not affected by the
//   on/off switch, Ctrl+hover or the safe list. Only unticking the language removes it.
//
// Coverage:
// - <img>, <video>, <iframe>, <canvas>, <embed>, <object>, SVG <image>, inline-style backgrounds
// - background images set from stylesheets (found via getComputedStyle, tagged with BG_ATTR)
// - web components: rules are mirrored into shadow roots by shadow.js (MAIN world)
// - optional: <svg> graphics (state.blurSvg)
// - no flash on load: background.js registers blur-early.css while blur is on; it applies until
//   this script marks the page READY_ATTR.
(() => {
  if (window.__jpdBlurLoaded) return;
  window.__jpdBlurLoaded = true;

  const DEFAULTS = {
    enabled: false, blurAmount: 10, isGrayscale: false, unblurOnCtrlHover: true,
    safeSites: [], textLangs: [], blurSvg: false,
  };
  const STYLE_ID = "jpd-blur-style";
  const READY_ATTR = "data-jpd-ready";
  const BG_ATTR = "data-jpd-bg";
  const TEXT_CLASS = "jpd-blur-text";
  const SHADOW_EVENT = "jpd-blur-shadow-css";   // -> shadow.js
  const SHADOW_HELLO = "jpd-blur-shadow-hello"; // <- shadow.js asks for current CSS

  const BASE_MEDIA = [
    "img", "image", "video", "iframe", "canvas", "embed", "object",
    '[style*="url"]', '[src*="http"]', '[preview*=".mp4"]', `[${BG_ATTR}]`,
  ];

  // Unicode script character classes for each selectable language (keys shared with popup.js)
  const SCRIPTS = {
    english: "\\p{Script=Latin}",
    chinese: "\\p{Script=Han}",
    japanese: "\\p{Script=Hiragana}\\p{Script=Katakana}",
    korean: "\\p{Script=Hangul}",
    arabic: "\\p{Script=Arabic}",
    cyrillic: "\\p{Script=Cyrillic}",
    hindi: "\\p{Script=Devanagari}",
    thai: "\\p{Script=Thai}",
    hebrew: "\\p{Script=Hebrew}",
    greek: "\\p{Script=Greek}",
  };

  const root = document.documentElement;
  let state = { ...DEFAULTS };
  let mediaOn = false;
  let textOn = false;
  let ctrlDown = false;

  // Use the top-level page's host, so iframes on a safe site are left alone too
  const pageHost = (() => {
    try {
      const anc = location.ancestorOrigins;
      const top = anc && anc.length ? new URL(anc[anc.length - 1]).hostname : location.hostname;
      return top.replace(/^www\./, "");
    } catch {
      return location.hostname.replace(/^www\./, "");
    }
  })();
  const isSafe = (sites = []) => sites.some((s) => pageHost === s || pageHost.endsWith("." + s));
  const selectedLangs = () => (state.textLangs || []).filter((l) => SCRIPTS[l]);

  // ---------- CSS ----------
  // Selectors are relative (no html prefix) so the same text works inside shadow roots.
  function buildCSS() {
    let css = "";
    if (mediaOn) {
      const sel = [...BASE_MEDIA, ...(state.blurSvg ? ["svg"] : [])].join(", ");
      const filter = `grayscale(${state.isGrayscale ? 1 : 0}) blur(${Number(state.blurAmount) || 0}px)`;
      css += `:is(${sel}) { filter: ${filter} !important; }\n`;
      if (state.unblurOnCtrlHover && ctrlDown) css += `:is(${sel}):hover { filter: none !important; }\n`;
    }
    if (textOn) {
      // Language text: permanent, deliberately no hover/peek rule
      const t = Math.max(5, Math.round((Number(state.blurAmount) || 0) * 0.6));
      css += `.${TEXT_CLASS}, .${TEXT_CLASS}:hover { filter: blur(${t}px) !important; }\n`;
    }
    return css;
  }

  let styleEl = null;
  let lastCSS = "";
  function ensureStyle() {
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = STYLE_ID;
    }
    if (!styleEl.isConnected) (document.head || root).appendChild(styleEl);
    if (!root.hasAttribute(READY_ATTR)) root.setAttribute(READY_ATTR, "");
  }

  function render() {
    const css = buildCSS();
    ensureStyle();
    if (css === lastCSS && styleEl.textContent === css) return;
    lastCSS = css;
    styleEl.textContent = css;
    document.dispatchEvent(new CustomEvent(SHADOW_EVENT, { detail: css }));
  }
  document.addEventListener(SHADOW_HELLO, () => {
    document.dispatchEvent(new CustomEvent(SHADOW_EVENT, { detail: lastCSS }));
  });

  // Put our <style> / ready flag back if the page removes them (SPA head swaps, attribute resets)
  new MutationObserver(() => { if (styleEl) ensureStyle(); })
    .observe(root, { childList: true, attributes: true, attributeFilter: [READY_ATTR] });
  const watchHead = () => {
    if (document.head) new MutationObserver(() => styleEl && ensureStyle()).observe(document.head, { childList: true });
  };
  document.head ? watchHead() : document.addEventListener("DOMContentLoaded", watchHead, { once: true });

  // ---------- Mutation watcher shared by text + media scanning ----------
  function createWatcher(options, onRecords, delay) {
    let obs = null;
    let timer = 0;
    let records = [];
    const roots = new Set([root]);
    const flush = () => {
      timer = 0;
      const batch = records;
      records = [];
      onRecords(batch);
    };
    return {
      roots,
      get running() { return !!obs; },
      start() {
        if (obs) return;
        obs = new MutationObserver((muts) => {
          records.push(...muts);
          if (!timer) timer = setTimeout(flush, delay);
        });
        roots.forEach((r) => obs.observe(r, options));
      },
      stop() {
        obs?.disconnect();
        obs = null;
        clearTimeout(timer);
        timer = 0;
        records = [];
      },
      observe(r) {
        if (roots.has(r)) return;
        roots.add(r);
        obs?.observe(r, options);
      },
      // run fn without reacting to our own DOM changes
      pause(fn) {
        obs?.disconnect();
        try { fn(); } finally {
          if (obs) roots.forEach((r) => obs.observe(r, options));
        }
      },
    };
  }

  // ---------- Media: stylesheet background images (+ shadow roots) ----------
  let queue = [];
  let pumpTimer = 0;
  let seen = new WeakSet();
  const NO_BG = new Set(["SCRIPT", "STYLE", "LINK", "META", "TITLE", "HEAD", "NOSCRIPT", "TEMPLATE", "BR", "SOURCE", "TRACK"]);

  const media = createWatcher(
    { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] },
    (recs) => {
      for (const r of recs) {
        if (r.type === "childList") r.addedNodes.forEach((n) => queue.push([n, false]));
        else queue.push([r.target, true]); // class/style change: recheck it and its subtree
      }
      pump();
    },
    150
  );

  function checkBg(el) {
    if (el === root || el === document.body || el.hasAttribute(BG_ATTR) || NO_BG.has(el.tagName)) return;
    const bi = getComputedStyle(el).backgroundImage;
    if (bi && bi !== "none" && bi.includes("url(")) el.setAttribute(BG_ATTR, "");
  }

  function pump() {
    if (!pumpTimer && queue.length) pumpTimer = setTimeout(processQueue, 0);
  }

  // Work in ~10ms slices so big pages don't stutter
  function processQueue() {
    pumpTimer = 0;
    if (!mediaOn) { queue = []; return; }
    const end = performance.now() + 10;
    while (queue.length && performance.now() < end) {
      const [n, force] = queue.pop();
      if (!n || !n.isConnected) continue;
      if (n.nodeType === Node.ELEMENT_NODE) {
        if (!force && seen.has(n)) continue;
        seen.add(n);
        checkBg(n);
        if (n.shadowRoot) {
          media.observe(n.shadowRoot);
          queue.push([n.shadowRoot, force]);
        }
      } else if (n.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
        continue;
      }
      for (const c of n.children) queue.push([c, force]);
    }
    pump();
  }

  function syncMedia() {
    if (mediaOn && !media.running) {
      media.start();
      seen = new WeakSet();
      queue.push([root, false]);
      pump();
    } else if (!mediaOn && media.running) {
      media.stop();
      queue = [];
    }
  }

  // ---------- Text blocking ----------
  // Runs of text in the selected scripts get wrapped in <span class=TEXT_CLASS>, which the CSS blurs.
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT", "SELECT", "OPTION", "TITLE", "CODE", "PRE", "SVG", "TEMPLATE"]);
  let textRegex = null; // regex for the currently wrapped languages
  let wrappedKey = "";  // which languages the existing spans were made for

  const text = createWatcher(
    { childList: true, subtree: true, characterData: true },
    (recs) => {
      const nodes = new Set();
      for (const r of recs) {
        if (r.type === "characterData") nodes.add(r.target);
        else r.addedNodes.forEach((n) => nodes.add(n));
      }
      text.pause(() => nodes.forEach((n) => n.isConnected && scanText(n)));
    },
    120
  );

  function buildRegex(langs) {
    const cls = langs.map((l) => SCRIPTS[l]).join("");
    if (!cls) return null;
    // a run of script characters, allowing spaces/punctuation/digits between them
    return new RegExp(`[${cls}](?:[${cls}\\s\\p{P}\\p{N}]*[${cls}])?`, "gu");
  }

  function skipTextNode(node) {
    for (let el = node.parentElement; el; el = el.parentElement) {
      if (SKIP.has(el.tagName.toUpperCase()) || el.classList.contains(TEXT_CLASS) || el.isContentEditable) return true;
      if (el === document.body) break;
    }
    return false;
  }

  function wrapTextNode(node) {
    const str = node.data;
    textRegex.lastIndex = 0;
    if (!textRegex.test(str) || skipTextNode(node)) return;
    textRegex.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of str.matchAll(textRegex)) {
      if (m.index > last) frag.append(str.slice(last, m.index));
      const span = document.createElement("span");
      span.className = TEXT_CLASS;
      span.textContent = m[0];
      frag.append(span);
      last = m.index + m[0].length;
    }
    if (last < str.length) frag.append(str.slice(last));
    node.replaceWith(frag);
  }

  const skipFilter = {
    acceptNode: (n) =>
      n.nodeType === Node.ELEMENT_NODE && SKIP.has(n.tagName.toUpperCase())
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  };

  function scanText(start) {
    if (!textRegex || !start) return;
    if (start.nodeType === Node.TEXT_NODE) return wrapTextNode(start);
    const isEl = start.nodeType === Node.ELEMENT_NODE;
    if (!isEl && start.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (isEl && SKIP.has(start.tagName.toUpperCase())) return;

    const texts = [];
    const shadows = isEl && start.shadowRoot ? [start.shadowRoot] : [];
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, skipFilter);
    while (walker.nextNode()) {
      const n = walker.currentNode;
      if (n.nodeType === Node.TEXT_NODE) texts.push(n);
      else if (n.shadowRoot) shadows.push(n.shadowRoot);
    }
    texts.forEach(wrapTextNode);
    for (const sr of shadows) {
      text.observe(sr);
      scanText(sr);
    }
  }

  function unwrapAll() {
    text.pause(() => {
      for (const r of text.roots) {
        r.querySelectorAll("." + TEXT_CLASS).forEach((span) => {
          const parent = span.parentNode;
          span.replaceWith(span.textContent);
          parent?.normalize();
        });
      }
    });
  }

  function syncText() {
    const langs = selectedLangs();
    const key = langs.slice().sort().join(",");
    if (key !== wrappedKey) {
      text.stop();
      if (wrappedKey) unwrapAll();
      wrappedKey = "";
      textRegex = null;
    }
    if (!key || text.running) return;
    textRegex = buildRegex(langs);
    wrappedKey = key;
    text.start();
    text.pause(() => scanText(document.body || root));
  }

  // ---------- Apply state ----------
  function apply() {
    mediaOn = !!state.enabled && !isSafe(state.safeSites);
    textOn = selectedLangs().length > 0; // ignores the on/off switch and the safe list
    render();
    syncText();
    syncMedia();
  }

  // ---------- Ctrl tracking ----------
  const setCtrl = (v) => {
    if (v === ctrlDown) return;
    ctrlDown = v;
    if (mediaOn && state.unblurOnCtrlHover) render();
  };
  const opts = { capture: true, passive: true };
  addEventListener("keydown", (e) => { if (e.key === "Control") setCtrl(true); }, opts);
  addEventListener("keyup", (e) => { if (e.key === "Control") setCtrl(false); }, opts);
  // mousemove carries ctrlKey, so frames that don't have keyboard focus stay in sync too
  addEventListener("mousemove", (e) => setCtrl(e.ctrlKey), opts);
  addEventListener("blur", () => setCtrl(false));
  document.addEventListener("visibilitychange", () => { if (document.hidden) setCtrl(false); });

  // ---------- Alt+B (blur) / Alt+A (ad block) fallback ----------
  // chrome.commands handles these when Chrome has them bound (they then never reach the page).
  // If one isn't bound (e.g. extension updated rather than freshly installed, or a non-English
  // keyboard layout), catch it here. e.code = physical key, so it works on any layout.
  addEventListener("keydown", (e) => {
    if ((e.code !== "KeyB" && e.code !== "KeyA") || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === "KeyA") {
      chrome.storage.local.get("adblock").then(({ adblock }) => {
        // ad block is on by default (ADBLOCK_DEFAULTS in adblock/adblock.js)
        chrome.storage.local.set({ adblock: { ...adblock, enabled: !(adblock?.enabled ?? true) } });
      });
      return;
    }
    chrome.storage.local.get("blur").then(({ blur }) => {
      chrome.storage.local.set({ blur: { ...DEFAULTS, ...blur, enabled: !blur?.enabled } });
    });
  }, true);

  // ---------- State ----------
  chrome.storage.local.get("blur").then(({ blur }) => {
    state = { ...DEFAULTS, ...blur };
    apply();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.blur) return;
    state = { ...DEFAULTS, ...changes.blur.newValue };
    apply();
  });
})();
