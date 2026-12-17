// Blurs images & videos on every page. State lives in chrome.storage.local ("blur").
// - Alt+L (chrome.commands, handled in background.js) toggles blur on/off.
// - Holding Ctrl while hovering an element shows it unblurred.
// - Sites in the safe list (state.safeSites) are never blurred.
(() => {
  if (window.__jpdBlurLoaded) return;
  window.__jpdBlurLoaded = true;

  const STYLE_ID = "jpd-blur-style";
  const ON_CLASS = "jpd-blur-on";
  const CTRL_CLASS = "jpd-blur-ctrl";
  const DEFAULTS = { enabled: false, blurAmount: 10, isGrayscale: false, unblurOnCtrlHover: true, safeSites: [] };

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

  const SELECTOR = 'img, image, video, iframe, [style*="url"], [src*="http"], [preview*=".mp4"]';

  const root = document.documentElement;
  let state = { ...DEFAULTS };

  function buildCSS(s) {
    const filter = `grayscale(${s.isGrayscale ? 1 : 0}) blur(${Number(s.blurAmount) || 0}px)`;
    let css = `html.${ON_CLASS} :is(${SELECTOR}) { filter: ${filter} !important; }`;
    if (s.unblurOnCtrlHover) {
      css += `\nhtml.${ON_CLASS}.${CTRL_CLASS} :is(${SELECTOR}):hover { filter: none !important; }`;
    }
    return css;
  }

  function apply() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      (document.head || root).appendChild(style);
    }
    style.textContent = buildCSS(state);
    root.classList.toggle(ON_CLASS, !!state.enabled && !isSafe(state.safeSites));
  }

  // ---------- Ctrl tracking ----------
  let ctrlDown = false;
  const setCtrl = (v) => {
    if (v === ctrlDown) return;
    ctrlDown = v;
    root.classList.toggle(CTRL_CLASS, v);
  };
  const opts = { capture: true, passive: true };
  addEventListener("keydown", (e) => { if (e.key === "Control") setCtrl(true); }, opts);
  addEventListener("keyup", (e) => { if (e.key === "Control") setCtrl(false); }, opts);
  // mousemove carries ctrlKey, so frames that don't have keyboard focus stay in sync too
  addEventListener("mousemove", (e) => setCtrl(e.ctrlKey), opts);
  addEventListener("blur", () => setCtrl(false));
  document.addEventListener("visibilitychange", () => { if (document.hidden) setCtrl(false); });

  // ---------- Alt+L fallback ----------
  // chrome.commands handles Alt+L when Chrome has it bound (it then never reaches the page).
  // If it isn't bound (e.g. extension updated rather than freshly installed, or a non-English
  // keyboard layout), catch it here. e.code = physical key, so it works on any layout.
  addEventListener("keydown", (e) => {
    if (e.code !== "KeyL" || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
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
