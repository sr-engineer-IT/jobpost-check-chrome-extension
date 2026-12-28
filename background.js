importScripts("adblock/ewe.js", "adblock/lists.js", "adblock/adblock.js");

// Fetches JSON for the content script so cross-origin job APIs aren't blocked by CORS.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== "fetchJson") return;
  fetch(msg.url, { headers: { Accept: "application/json" }, credentials: "omit" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true; // keep the channel open for the async response
});

// ---------- Blur ----------
const BLUR_DEFAULTS = {
  enabled: false, blurAmount: 10, isGrayscale: false, unblurOnCtrlHover: true,
  safeSites: [], textLangs: [], blurSvg: false,
};

async function getBlur() {
  const { blur } = await chrome.storage.local.get("blur");
  return { ...BLUR_DEFAULTS, ...blur };
}

// Toolbar icon: colorful when blur is ON, grey when OFF.
let lastIcon = null;
async function updateIcon(enabled, force = false) {
  const c = enabled ? "on" : "off";
  if (c === lastIcon && !force) return;
  try {
    await chrome.action.setIcon({
      path: {
        16: `/images/icon-${c}-16.png`,
        32: `/images/icon-${c}-32.png`,
        48: `/images/icon-${c}-48.png`,
        128: `/images/icon-${c}-128.png`,
      },
    });
    lastIcon = c;
  } catch (err) {
    console.error("setIcon failed:", err);
  }
}

// Tooltip shows both states; the "AD" badge means ad block is on
async function updateLabels() {
  const [blur, ads] = await Promise.all([getBlur(), getAdblock()]);
  await chrome.action.setTitle({
    title: `Blur is ${blur.enabled ? "ON" : "OFF"} (Alt+B)\nAd block is ${ads.enabled ? "ON" : "OFF"} (Alt+A)`,
  });
  await chrome.action.setBadgeBackgroundColor({ color: "#10b981" });
  await chrome.action.setBadgeText({ text: ads.enabled ? "AD" : "" });
}

const refreshIcon = async (force = false) => updateIcon((await getBlur()).enabled, force);

// Sync the icon whenever the service worker wakes, so it can never get stuck on the wrong color
refreshIcon(true);
updateLabels();

// ---------- No-flash early blur ----------
// While blur is on, blur-early.css is injected at document_start (before anything paints) on every
// site except the safe list. blur.js then takes over with the real settings.
const EARLY_ID = "jpd-blur-early";
let earlyChain = Promise.resolve();
let earlyKey = null;

function syncEarlyCSS(blur, force = false) {
  const key = JSON.stringify([!!blur.enabled, blur.safeSites || []]);
  if (key === earlyKey && !force) return earlyChain;
  earlyKey = key;
  earlyChain = earlyChain.then(async () => {
    try {
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [EARLY_ID] });
      if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [EARLY_ID] });
      if (!blur.enabled) return;
      const script = {
        id: EARLY_ID,
        matches: ["http://*/*", "https://*/*"],
        css: ["blur-early.css"],
        runAt: "document_start",
        allFrames: true,
        matchOriginAsFallback: true,
        persistAcrossSessions: true,
      };
      const exclude = (blur.safeSites || []).map((s) => `*://*.${s}/*`); // also matches the bare domain
      try {
        await chrome.scripting.registerContentScripts([{ ...script, ...(exclude.length && { excludeMatches: exclude }) }]);
      } catch (err) {
        // e.g. a safe-list entry that isn't a valid match pattern: still avoid the flash elsewhere
        console.warn("early CSS with excludes failed, retrying without:", err);
        await chrome.scripting.registerContentScripts([script]);
      }
    } catch (err) {
      console.error("syncEarlyCSS failed:", err);
    }
  });
  return earlyChain;
}

chrome.runtime.onInstalled.addListener(async () => {
  const blur = await getBlur(); // keeps existing settings on update
  await chrome.storage.local.set({ blur });
  updateIcon(blur.enabled, true);
  syncEarlyCSS(blur, true);
});

chrome.runtime.onStartup.addListener(async () => {
  refreshIcon(true);
  syncEarlyCSS(await getBlur(), true);
});
chrome.tabs.onActivated.addListener(() => refreshIcon());
chrome.windows.onFocusChanged.addListener(() => refreshIcon());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.blur || changes.adblock) updateLabels();
  if (!changes.blur) return;
  const blur = { ...BLUR_DEFAULTS, ...changes.blur.newValue };
  updateIcon(blur.enabled);
  syncEarlyCSS(blur);
});

// Alt+B and Alt+A (see "commands" in manifest.json)
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-adblock") {
    const adblock = await getAdblock();
    adblock.enabled = !adblock.enabled;
    await chrome.storage.local.set({ adblock });
    return;
  }
  if (command !== "toggle-blur") return;
  const blur = await getBlur();
  blur.enabled = !blur.enabled;
  await chrome.storage.local.set({ blur });
});
