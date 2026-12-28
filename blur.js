// Blurs images & videos on every page. State lives in chrome.storage.local ("blur").
// - Alt+B (chrome.commands, handled in background.js) toggles blur on/off.
// - Holding Ctrl while hovering an element shows it unblurred.
// - Sites in the safe list (state.safeSites) are never blurred.
// - Text written in selected languages (state.textLangs) is ALWAYS blurred: not affected by the
//   on/off switch, Ctrl+hover or the safe list. Only unticking the language removes it.
//
// - Right-click > "Blur / unblur this" or Alt+X flips a single element ("custom rules" below).
//   Custom blur also works while blur is off and on safe sites.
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
  const RULE_ATTR = "data-jpd-rule"; // "blur" | "clear", set by the user on one element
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
  let saved = {};           // custom rules remembered for this site: { selector: "blur" | "clear" }
  let hasMarks = false;     // whether any element got a RULE_ATTR in this page
  let embedCleared = false; // this frame sits in an <iframe> the user unblurred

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
  const mediaSel = () => [...BASE_MEDIA, ...(state.blurSvg ? ["svg"] : [])].join(", ");
  const savedSel = (rule) => Object.keys(saved).filter((s) => saved[s] === rule);
  // Everything with the given custom rule, or "" if there is none. An element's own mark beats a
  // saved rule. :is() is forgiving, so one bad saved selector can't break the whole stylesheet.
  function ruleSel(rule) {
    const other = rule === "blur" ? "clear" : "blur";
    const list = savedSel(rule).map((s) => `${s}:not([${RULE_ATTR}="${other}"])`);
    if (hasMarks) list.push(`[${RULE_ATTR}="${rule}"]`);
    return list.length ? `:is(${list.join(", ")})` : "";
  }

  // Selectors are relative (no html prefix) so the same text works inside shadow roots.
  function buildCSS() {
    let css = "";
    const targets = [];
    if (mediaOn) {
      const clear = ruleSel("clear");
      // a blurred parent would blur the cleared element too, so parents are let through as well
      targets.push(`:is(${mediaSel()})` + (clear && `:not(${clear}):not(:has(${clear}))`));
    }
    const custom = ruleSel("blur");
    if (custom) targets.push(custom);
    if (targets.length) {
      const filter = `grayscale(${state.isGrayscale ? 1 : 0}) blur(${Number(state.blurAmount) || 0}px)`;
      for (const t of targets) {
        css += `${t} { filter: ${filter} !important; }\n`;
        if (state.unblurOnCtrlHover && ctrlDown) css += `${t}:hover { filter: none !important; }\n`;
      }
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

  // ---------- Custom rules: blur / unblur one element ----------
  // Images, videos and embeds with a stable URL are remembered per site in chrome.storage.local
  // ("blurRules": { host: { selector: rule } }). Anything else is marked with RULE_ATTR and lasts
  // until reload. Incognito tabs never save, since the URLs would be a trace of the visit.
  const incognito = !!chrome.extension?.inIncognitoContext;
  let point = null; // last pointer position in this frame: { x, y, t }

  const shadowOf = (el) => {
    try { return chrome.dom.openOrClosedShadowRoot(el); } catch { return el.shadowRoot || null; }
  };
  const parentOf = (el) => el.parentElement || (el.parentNode instanceof ShadowRoot ? el.parentNode.host : null);
  const matches = (el, sel) => !!sel && el.matches(sel);

  function deepAll(sel, from = document, out = []) {
    for (const el of from.querySelectorAll("*")) {
      if (el.matches(sel)) out.push(el);
      const sr = shadowOf(el);
      if (sr) deepAll(sel, sr, out);
    }
    return out;
  }

  // Elements under a point, topmost first, looking inside web components
  function stackAt(x, y, from = document, out = []) {
    for (const el of from.elementsFromPoint(x, y)) {
      // a shadow root also reports elements around it, including its own host
      if (out.includes(el) || el.getRootNode() !== from) continue;
      const sr = shadowOf(el);
      if (sr) stackAt(x, y, sr, out);
      if (!out.includes(el)) out.push(el);
    }
    return out;
  }

  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
  function isOpaque(el) {
    const c = getComputedStyle(el).backgroundColor;
    return c !== "transparent" && !c.startsWith("rgba(") && !c.includes("/");
  }

  const isAutoBlurred = (el) => {
    if (!mediaOn || !matches(el, mediaSel())) return false;
    const clear = ruleSel("clear");
    return !clear || !(el.matches(clear) || el.querySelector(clear));
  };
  const isBlurred = (el) => matches(el, ruleSel("blur")) || isAutoBlurred(el);

  // What the user means by "this" at a point
  function pickTarget({ x, y }) {
    const stack = stackAt(x, y);
    let top = stack[0];
    if (!top) return null;
    while (top.classList.contains(TEXT_CLASS) && top.parentElement) top = top.parentElement;
    while (top.ownerSVGElement && top.localName !== "image") top = top.ownerSVGElement;

    // inside something the user blurred: that is what they want back
    const custom = ruleSel("blur");
    for (let el = top; el; el = parentOf(el)) if (matches(el, custom)) return el;

    // media, also when it's under see-through layers (but not behind text or a solid panel)
    const sel = mediaSel();
    let covered = false;
    for (const el of stack) {
      if (el === root || el === document.body) break;
      if (el.matches(sel)) return el;
      if (hasOwnText(el) || isOpaque(el)) { covered = true; break; }
    }
    // media with pointer-events: none isn't in the stack; look for it next to the target
    if (!covered) {
      for (let el = top, i = 0; el && el !== document.body && i < 3; el = parentOf(el), i++) {
        for (const m of el.querySelectorAll("img, video, canvas")) {
          const r = m.getBoundingClientRect();
          if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && m.checkVisibility()) return m;
        }
      }
    }
    // text on top of a blurred background
    for (let el = top; el; el = parentOf(el)) if (isAutoBlurred(el)) return el;

    return top === root || top === document.body ? null : top;
  }

  // Selector that finds the same media again after a reload, or null if there's no stable URL
  function stableSelector(el) {
    if (incognito) return null;
    const quote = (v) => `"${v.replace(/["\\]/g, "\\$&")}"`;
    const ok = (v) => !!v && v.length < 2000 && /^(https?:)?\//i.test(v) && !/[\x00-\x1f]/.test(v);
    const tag = el.localName;
    if (!["img", "video", "iframe"].includes(tag)) return null;
    for (const attr of tag === "video" ? ["src", "poster"] : ["src"]) {
      const v = el.getAttribute(attr);
      if (ok(v)) return `${tag}[${attr}=${quote(v)}]`;
    }
    const source = tag === "video" && el.querySelector(":scope > source[src]")?.getAttribute("src");
    return ok(source) ? `video:has(> source[src=${quote(source)}])` : null;
  }

  function mark(el, rule) {
    if (rule) {
      el.setAttribute(RULE_ATTR, rule);
      hasMarks = true;
    } else el.removeAttribute(RULE_ATTR);
  }

  async function toggleElement(el) {
    const want = isBlurred(el) ? "clear" : "blur";
    const auto = mediaOn && matches(el, mediaSel()) ? "blur" : "clear"; // without custom rules
    const next = { ...saved };

    if (want === "blur") {
      // unblurred items inside would keep this one clear
      if (hasMarks) el.querySelectorAll(`[${RULE_ATTR}="clear"]`).forEach((c) => mark(c, null));
      if (!incognito) for (const s of savedSel("clear")) if (el.querySelector(s)) delete next[s];
    }

    const key = stableSelector(el);
    const known = Object.keys(saved).filter((s) => el.matches(s));
    if (key) {
      mark(el, null);
      known.forEach((s) => delete next[s]);
      if (want !== auto) next[key] = want;
    } else {
      mark(el, want === (known.length ? saved[known[0]] : auto) ? null : want);
    }

    const changed = JSON.stringify(next) !== JSON.stringify(saved);
    saved = next;
    render();
    if (!changed) return;
    const { blurRules = {} } = await chrome.storage.local.get("blurRules");
    if (Object.keys(next).length) blurRules[pageHost] = next;
    else delete blurRules[pageHost];
    await chrome.storage.local.set({ blurRules });
  }

  // An <iframe> is blurred by the page around it, so a click inside is matched to that <iframe>.
  // Chrome can't map a frame id to its element, so background.js hands the inner frame a one-time
  // token, the frame posts it to its parent, and the sender window tells which <iframe> it is.
  const TOKEN_KEY = "jpdFrameToken";
  const hails = new Map(); // token -> sender window
  const waiting = new Map(); // token -> resolve
  addEventListener("message", (e) => {
    const token = e.data?.[TOKEN_KEY];
    if (typeof token !== "string") return;
    e.stopImmediatePropagation(); // not for the page
    if (waiting.has(token)) return waiting.get(token)(e.source);
    hails.set(token, e.source); // arrived before the request did
    if (hails.size > 50) hails.delete(hails.keys().next().value);
  }, true);

  async function embedFor(token) {
    const win = hails.get(token) || await new Promise((resolve) => {
      waiting.set(token, resolve);
      setTimeout(resolve, 1000, null);
    });
    hails.delete(token);
    waiting.delete(token);
    return win ? deepAll("iframe, frame, object").find((el) => el.contentWindow === win) : null;
  }
  const isCleared = (el) => mediaOn && matches(el, ruleSel("clear"));

  // Frames inside an unblurred embed stop blurring their own media. Blurred until told otherwise.
  async function checkEmbed() {
    if (window === top) return;
    const cleared = !!state.enabled && !isSafe(state.safeSites) &&
      !!(await chrome.runtime.sendMessage({ type: "blurEmbedCleared" }).catch(() => false));
    if (cleared === embedCleared) return;
    embedCleared = cleared;
    apply();
  }

  // Requests from background.js
  const handlers = {
    blurPointer: () => point?.t || 0,
    blurToggleAt: async () => {
      const el = point && pickTarget(point);
      if (el) await toggleElement(el);
    },
    // Embeds act as one unit while they are blurred or were unblurred by the user
    blurToggleEmbed: async ({ token }) => {
      const el = await embedFor(token);
      if (!el || !(isBlurred(el) || isCleared(el))) return false;
      await toggleElement(el);
      return true;
    },
    // Without a token: answers only if it's the same for every embed here, else "which"
    blurIsEmbedCleared: async ({ token }) => {
      if (!mediaOn || !ruleSel("clear")) return embedCleared;
      if (!token) return "which";
      const el = await embedFor(token);
      return !!el && isCleared(el);
    },
    blurSendToken: ({ token }) => { parent.postMessage({ [TOKEN_KEY]: token }, "*"); },
    blurRecheck: () => checkEmbed(),
    blurCountMarks: () => (hasMarks ? deepAll(`[${RULE_ATTR}]`).length : 0),
    blurResetMarks: ({ host }) => {
      if (host && host !== pageHost) return;
      if (hasMarks) deepAll(`[${RULE_ATTR}]`).forEach((el) => mark(el, null));
      hasMarks = false;
      render();
    },
  };
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    const handler = Object.hasOwn(handlers, msg?.type) && handlers[msg.type];
    if (!handler) return;
    Promise.resolve(handler(msg)).then(sendResponse, (err) => {
      console.error("Blur:", err);
      sendResponse(null);
    });
    return true;
  });

  const trackPoint = (e) => { point = { x: e.clientX, y: e.clientY, t: Date.now() }; };
  addEventListener("mousemove", trackPoint, { capture: true, passive: true });
  addEventListener("contextmenu", trackPoint, { capture: true, passive: true });

  // ---------- Apply state ----------
  function apply() {
    mediaOn = !!state.enabled && !isSafe(state.safeSites) && !embedCleared;
    textOn = selectedLangs().length > 0; // ignores the on/off switch and the safe list
    render();
    syncText();
    syncMedia();
  }

  // ---------- Ctrl tracking ----------
  const setCtrl = (v) => {
    if (v === ctrlDown) return;
    ctrlDown = v;
    if (state.unblurOnCtrlHover && (mediaOn || ruleSel("blur"))) render();
  };
  const opts = { capture: true, passive: true };
  addEventListener("keydown", (e) => { if (e.key === "Control") setCtrl(true); }, opts);
  addEventListener("keyup", (e) => { if (e.key === "Control") setCtrl(false); }, opts);
  // mousemove carries ctrlKey, so frames that don't have keyboard focus stay in sync too
  addEventListener("mousemove", (e) => setCtrl(e.ctrlKey), opts);
  addEventListener("blur", () => setCtrl(false));
  document.addEventListener("visibilitychange", () => { if (document.hidden) setCtrl(false); });

  // ---------- Alt+B (blur) / Alt+A (ad block) / Alt+X (one element) fallback ----------
  // chrome.commands handles these when Chrome has them bound (they then never reach the page).
  // If one isn't bound (e.g. extension updated rather than freshly installed, or a non-English
  // keyboard layout), catch it here. e.code = physical key, so it works on any layout.
  addEventListener("keydown", (e) => {
    if (!["KeyB", "KeyA", "KeyX"].includes(e.code) || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.code === "KeyX") {
      chrome.runtime.sendMessage({ type: "blurToggleHovered" }).catch(() => {});
      return;
    }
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
  chrome.storage.local.get(["blur", "blurRules"]).then(({ blur, blurRules }) => {
    state = { ...DEFAULTS, ...blur };
    saved = blurRules?.[pageHost] || {};
    apply();
    checkEmbed();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(changes.blur || changes.blurRules)) return;
    if (changes.blur) state = { ...DEFAULTS, ...changes.blur.newValue };
    if (changes.blurRules) saved = changes.blurRules.newValue?.[pageHost] || {};
    apply();
    setTimeout(checkEmbed, 100); // let the page around this frame take the change in first
  });
})();
