const MAX_BLUR = 20;
const DEFAULTS = { enabled: false, blurAmount: 10, isGrayscale: false, unblurOnCtrlHover: true, safeSites: [], textLangs: [], blurSvg: false };

// Keys must match SCRIPTS in blur.js
const LANGS = [
  { key: "english", name: "English", sample: "Abc" },
  { key: "chinese", name: "Chinese", sample: "中文" },
  { key: "japanese", name: "Japanese", sample: "かな" },
  { key: "korean", name: "Korean", sample: "123" },
  { key: "arabic", name: "Arabic", sample: "عربي" },
  { key: "cyrillic", name: "Cyrillic", sample: "Рус" },
  { key: "hindi", name: "Hindi", sample: "हिन्दी" },
  { key: "thai", name: "Thai", sample: "ไทย" },
  { key: "hebrew", name: "Hebrew", sample: "עברית" },
  { key: "greek", name: "Greek", sample: "Ελλ" },
];

const $ = (id) => document.getElementById(id);
let state = { ...DEFAULTS };
let ctrlDown = false;
let hoveringPreview = false;
let currentHost = null; // hostname of the active tab, without "www."

const isSafeHost = (host, sites = []) => !!host && sites.some((s) => host === s || host.endsWith("." + s));

async function save(patch) {
  const { blur } = await chrome.storage.local.get("blur");
  state = { ...DEFAULTS, ...blur, ...patch };
  render();
  await chrome.storage.local.set({ blur: state });
}

const percent = (v) => Math.round((v / MAX_BLUR) * 100);

function renderPreview() {
  const peeking = state.unblurOnCtrlHover && ctrlDown && hoveringPreview;
  const active = state.enabled && !peeking;
  $("scene").style.filter = active
    ? `grayscale(${state.isGrayscale ? 1 : 0}) blur(${state.blurAmount}px)`
    : "none";
  $("previewTag").textContent = !state.enabled ? "Original" : peeking ? "Peeking" : "Blurred";
}

function render() {
  const on = !!state.enabled;
  $("app").classList.toggle("on", on);
  $("power").setAttribute("aria-checked", String(on));
  $("powerTitle").textContent = on ? "Blur is on" : "Blur is off";
  $("statusText").textContent = on ? "Active" : "Off";

  $("blurRange").value = state.blurAmount;
  $("blurRange").style.setProperty("--fill", `${percent(state.blurAmount)}%`);
  $("blurOut").value = `${percent(state.blurAmount)}%`;
  $("isGrayscale").checked = !!state.isGrayscale;
  $("unblurOnCtrlHover").checked = !!state.unblurOnCtrlHover;
  $("blurSvg").checked = !!state.blurSvg;
  renderPreview();
  renderSite();
  renderLangs();
}

function buildLangGrid() {
  $("langGrid").innerHTML = LANGS.map((l) => `
    <label class="lang">
      <input type="checkbox" value="${l.key}">
      <span class="lang-box"><svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg></span>
      <span class="lang-name">${l.name}</span>
      <span class="lang-sample">${l.sample}</span>
    </label>`).join("");
  $("langGrid").addEventListener("change", () => {
    const textLangs = [...$("langGrid").querySelectorAll("input:checked")].map((i) => i.value);
    save({ textLangs });
  });
  $("langsClear").addEventListener("click", () => save({ textLangs: [] }));
}

function renderLangs() {
  const selected = new Set(state.textLangs || []);
  $("langGrid").querySelectorAll("input").forEach((i) => (i.checked = selected.has(i.value)));
  const names = LANGS.filter((l) => selected.has(l.key)).map((l) => l.name);
  $("langsSummary").textContent = names.length
    ? `${names.length} selected`
    : "Pick languages you don't want to see";
  $("langsClear").hidden = names.length === 0;
  $("settingsDot").hidden = names.length === 0;
  $("settingsDot").textContent = names.length;
}

// ---------- Views ----------
function showSettings(open) {
  $("mainView").hidden = open;
  $("settingsView").hidden = !open;
}
$("openSettings").addEventListener("click", () => showSettings(true));
$("closeSettings").addEventListener("click", () => showSettings(false));
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("settingsView").hidden) { e.preventDefault(); showSettings(false); }
});

buildLangGrid();

function renderSite() {
  const blurSafe = isSafeHost(currentHost, state.safeSites);
  const adSafe = isSafeHost(currentHost, ads.safeSites);
  $("site").classList.toggle("safe", blurSafe || adSafe);
  $("siteBtn").classList.toggle("safe", blurSafe);
  $("adSiteBtn").classList.toggle("safe", adSafe);
  $("siteBtnText").textContent = blurSafe ? "Blur here again" : "Don't blur here";
  $("adSiteBtnText").textContent = adSafe ? "Block ads again" : "Allow ads here";
  $("siteBtn").title = blurSafe ? "Remove site from your blur safe list" : "Add site to your blur safe list";
  $("adSiteBtn").title = adSafe ? "Remove site from your ad block safe list" : "Add site to your ad block safe list";
  $("siteBtn").disabled = $("adSiteBtn").disabled = !currentHost;
  $("siteAvatar").textContent = currentHost ? currentHost[0] : "–";
  $("siteHost").textContent = currentHost || "This page";
  $("siteStatus").textContent = !currentHost
    ? "Safe list isn't available on this page"
    : blurSafe && adSafe ? "Safe site for blur and ads"
    : blurSafe ? "Safe site for blur"
    : adSafe ? "Safe site for ads"
    : "Not on a safe list";
}

// ---------- Ad block ----------
const AD_DEFAULTS = { enabled: true, safeSites: [] }; // same as adblock/adblock.js
let ads = { ...AD_DEFAULTS };
let currentTabId = null;
let adsAtOpen = null; // whether ads were blocked on this site when the popup opened

const adsBlockedHere = () => !!ads.enabled && !isSafeHost(currentHost, ads.safeSites);

async function saveAds(patch) {
  const { adblock } = await chrome.storage.local.get("adblock");
  ads = { ...AD_DEFAULTS, ...adblock, ...patch };
  renderAds();
  await chrome.storage.local.set({ adblock: ads });
}

function renderAds() {
  $("adPower").setAttribute("aria-checked", String(!!ads.enabled));
  $("adPowerTitle").textContent = ads.enabled ? "Ad block is on" : "Ad block is off";
  $("adReload").hidden = !currentHost || adsAtOpen === null || adsAtOpen === adsBlockedHere();
  renderSite();
}

$("adPower").addEventListener("click", () => saveAds({ enabled: !ads.enabled }));
$("adSiteBtn").addEventListener("click", () => currentHost && saveAds({ safeSites: toggleHost(ads.safeSites) }));
$("adReload").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "adblockReloadTab", tabId: currentTabId }).catch(() => {});
  window.close();
});

// ---------- Custom blur / unblur choices (right-click menu, Alt+X) ----------
// Saved ones are in storage; the rest live in the page until it reloads (see blur.js)
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

async function countMarks() {
  if (currentTabId === null || !currentHost) return 0;
  const frames = await chrome.webNavigation.getAllFrames({ tabId: currentTabId }).catch(() => null) || [];
  const counts = await Promise.all(frames.map((f) =>
    chrome.tabs.sendMessage(currentTabId, { type: "blurCountMarks" }, { frameId: f.frameId }).catch(() => 0)));
  return counts.reduce((sum, n) => sum + (Number(n) || 0), 0);
}

async function renderRules() {
  const [{ blurRules = {} }, marks] = await Promise.all([chrome.storage.local.get("blurRules"), countMarks()]);
  const here = Object.keys(blurRules[currentHost] || {}).length + marks;
  $("siteRules").hidden = !here;
  $("siteRulesText").textContent = `${plural(here, "custom item")} here`;

  const sites = Object.values(blurRules);
  const total = sites.reduce((sum, r) => sum + Object.keys(r).length, 0);
  $("allRulesText").textContent = total ? `${total} saved on ${plural(sites.length, "site")}` : "Nothing saved";
}

async function resetRules(host) {
  await chrome.runtime.sendMessage({ type: "blurResetRules", host }).catch(() => {});
  renderRules();
}
$("siteRulesReset").addEventListener("click", () => currentHost && resetRules(currentHost));
$("allRulesReset").addEventListener("click", () => resetRules(null));

// ---------- Controls ----------
$("power").addEventListener("click", () => save({ enabled: !state.enabled }));

$("blurRange").addEventListener("input", (e) => {
  state.blurAmount = Number(e.target.value);
  render(); // live preview while dragging
});
$("blurRange").addEventListener("change", (e) => save({ blurAmount: Number(e.target.value) }));
$("isGrayscale").addEventListener("change", (e) => save({ isGrayscale: e.target.checked }));
$("unblurOnCtrlHover").addEventListener("change", (e) => save({ unblurOnCtrlHover: e.target.checked }));
$("blurSvg").addEventListener("change", (e) => save({ blurSvg: e.target.checked }));

// Add the current site to a safe list, or take it (and any parent entry covering it) off
const toggleHost = (sites = []) =>
  isSafeHost(currentHost, sites)
    ? sites.filter((s) => !(currentHost === s || currentHost.endsWith("." + s)))
    : [...sites, currentHost];
$("siteBtn").addEventListener("click", () => currentHost && save({ safeSites: toggleHost(state.safeSites) }));

$("editKeys").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

// Ctrl + hover works on the preview too
$("preview").addEventListener("mouseenter", () => { hoveringPreview = true; renderPreview(); });
$("preview").addEventListener("mouseleave", () => { hoveringPreview = false; renderPreview(); });
addEventListener("keydown", (e) => { if (e.key === "Control") { ctrlDown = true; renderPreview(); } });
// Alt+B / Alt+A also work while the popup has focus (any keyboard layout)
addEventListener("keydown", (e) => {
  if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.repeat) return;
  if (e.code === "KeyB") { e.preventDefault(); save({ enabled: !state.enabled }); }
  if (e.code === "KeyA") { e.preventDefault(); saveAds({ enabled: !ads.enabled }); }
});
addEventListener("keyup", (e) => { if (e.key === "Control") { ctrlDown = false; renderPreview(); } });
addEventListener("mousemove", (e) => { if (e.ctrlKey !== ctrlDown) { ctrlDown = e.ctrlKey; renderPreview(); } });

// ---------- Shortcut label (reflects the user's actual binding) ----------
// Without a Chrome binding, the fallback handlers in blur.js/popup.js cover the default keys
function keysHTML(shortcut) {
  return shortcut.split("+").map((k) => `<kbd>${k}</kbd>`).join("");
}
chrome.commands.getAll((cmds) => {
  const show = (name, fallback, id) => {
    $(id).innerHTML = keysHTML(cmds.find((c) => c.name === name)?.shortcut || fallback);
  };
  show("toggle-blur", "Alt+B", "toggleKeyInline");
  show("toggle-adblock", "Alt+A", "adKeyInline");
  show("toggle-element", "Alt+X", "elementKeyInline");
});

// Stay in sync if a shortcut is pressed while the popup is open
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.blur) {
    state = { ...DEFAULTS, ...changes.blur.newValue };
    render();
  }
  if (area === "local" && changes.adblock) {
    ads = { ...AD_DEFAULTS, ...changes.adblock.newValue };
    renderAds();
  }
  if (area === "local" && changes.blurRules) renderRules();
});

const tabReady = chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  currentTabId = tab?.id ?? null;
  try {
    const u = new URL(tab?.url || "");
    if (u.protocol === "http:" || u.protocol === "https:") currentHost = u.hostname.replace(/^www\./, "");
  } catch {}
  renderSite();
});

chrome.storage.local.get("blur").then(({ blur }) => {
  state = { ...DEFAULTS, ...blur };
  render();
});

tabReady.then(renderRules);

Promise.all([chrome.storage.local.get("adblock"), tabReady]).then(([{ adblock }]) => {
  ads = { ...AD_DEFAULTS, ...adblock };
  adsAtOpen = adsBlockedHere();
  renderAds();
});
