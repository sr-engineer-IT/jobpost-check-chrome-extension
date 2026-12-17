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
  const btn = $("siteBtn");
  if (!currentHost) {
    $("site").classList.remove("safe");
    $("siteAvatar").textContent = "–";
    $("siteHost").textContent = "This page";
    $("siteStatus").textContent = "Safe list isn't available on this page";
    $("siteBtnText").textContent = "Add site to your safe list";
    btn.disabled = true;
    return;
  }
  const safe = isSafeHost(currentHost, state.safeSites);
  $("site").classList.toggle("safe", safe);
  $("siteAvatar").textContent = currentHost[0];
  $("siteHost").textContent = currentHost;
  $("siteStatus").textContent = safe
    ? "Safe site: never blurred here"
    : state.enabled ? "Images & videos are blurred here" : "Will be blurred when blur is on";
  $("siteBtnText").textContent = safe ? "Remove site from your safe list" : "Add site to your safe list";
  btn.disabled = false;
}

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

$("siteBtn").addEventListener("click", () => {
  if (!currentHost) return;
  const sites = state.safeSites || [];
  const safeSites = isSafeHost(currentHost, sites)
    ? sites.filter((s) => !(currentHost === s || currentHost.endsWith("." + s)))
    : [...sites, currentHost];
  save({ safeSites });
});

$("editKeys").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));

// Ctrl + hover works on the preview too
$("preview").addEventListener("mouseenter", () => { hoveringPreview = true; renderPreview(); });
$("preview").addEventListener("mouseleave", () => { hoveringPreview = false; renderPreview(); });
addEventListener("keydown", (e) => { if (e.key === "Control") { ctrlDown = true; renderPreview(); } });
// Alt+L also works while the popup has focus (any keyboard layout)
addEventListener("keydown", (e) => {
  if (e.code === "KeyL" && e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.repeat) {
    e.preventDefault();
    save({ enabled: !state.enabled });
  }
});
addEventListener("keyup", (e) => { if (e.key === "Control") { ctrlDown = false; renderPreview(); } });
addEventListener("mousemove", (e) => { if (e.ctrlKey !== ctrlDown) { ctrlDown = e.ctrlKey; renderPreview(); } });

// ---------- Shortcut label (reflects the user's actual binding) ----------
function keysHTML(shortcut) {
  shortcut ||= "Alt+L"; // fallback handler in blur.js/popup.js covers it when Chrome has no binding
  return shortcut.split("+").map((k) => `<kbd>${k}</kbd>`).join("");
}
chrome.commands.getAll((cmds) => {
  const cmd = cmds.find((c) => c.name === "toggle-blur");
  const html = keysHTML(cmd?.shortcut);
  $("toggleKeyInline").innerHTML = html;
  $("toggleKeyFoot").innerHTML = html;
});

// Stay in sync if Alt+L is pressed while the popup is open
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.blur) {
    state = { ...DEFAULTS, ...changes.blur.newValue };
    render();
  }
});

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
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
