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

// ---------- Blur / unblur one element ----------
// blur.js does the work; this routes a request to the right frame. ("blurRules" = saved choices)
const MENU_ID = "blur-element";
const askFrame = (tabId, frameId, msg) => chrome.tabs.sendMessage(tabId, msg, { frameId }).catch(() => null);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Blur / unblur this",
      contexts: ["page", "frame", "selection", "link", "editable", "image", "video", "audio"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    });
  });
});

// [{ parent, child }] frame pairs from the top page down to frameId
async function embedChain(tabId, frameId) {
  const frames = new Map((await chrome.webNavigation.getAllFrames({ tabId }) || []).map((f) => [f.frameId, f]));
  const chain = [];
  for (let f = frames.get(frameId); f && f.parentFrameId >= 0; f = frames.get(f.parentFrameId)) {
    chain.unshift({ parent: f.parentFrameId, child: f.frameId });
  }
  return chain;
}

// Ask a page about the <iframe> that holds the given child frame (see embedFor in blur.js)
async function askAboutEmbed(tabId, { parent, child }, type) {
  const token = crypto.randomUUID();
  const answer = askFrame(tabId, parent, { type, token });
  askFrame(tabId, child, { type: "blurSendToken", token });
  return answer;
}

async function toggleElement(tabId, frameId) {
  let done = false;
  for (const link of await embedChain(tabId, frameId)) {
    done = await askAboutEmbed(tabId, link, "blurToggleEmbed");
    if (done) break;
  }
  if (!done) await askFrame(tabId, frameId, { type: "blurToggleAt" });
  await chrome.tabs.sendMessage(tabId, { type: "blurRecheck" }).catch(() => {});
}

// Alt+X: the frame the mouse moved in last
async function toggleHovered(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({ tabId }) || [];
  const times = await Promise.all(frames.map((f) => askFrame(tabId, f.frameId, { type: "blurPointer" })));
  const latest = Math.max(0, ...times.map(Number));
  if (latest) await toggleElement(tabId, frames[times.indexOf(latest)].frameId);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID && tab) toggleElement(tab.id, info.frameId ?? 0);
});

// host: only that site; null: every site
async function resetRules(host) {
  const { blurRules = {} } = await chrome.storage.local.get("blurRules");
  if (host) delete blurRules[host];
  await chrome.storage.local.set({ blurRules: host ? blurRules : {} });
  const tabs = await chrome.tabs.query({});
  const send = (msg) => Promise.all(tabs.map((t) => chrome.tabs.sendMessage(t.id, msg).catch(() => {})));
  await send({ type: "blurResetMarks", host });
  await send({ type: "blurRecheck" });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "blurToggleHovered" && sender.tab) {
    toggleHovered(sender.tab.id);
  } else if (msg?.type === "blurEmbedCleared" && sender.tab) {
    (async () => {
      for (const link of await embedChain(sender.tab.id, sender.frameId)) {
        let cleared = await askFrame(sender.tab.id, link.parent, { type: "blurIsEmbedCleared" });
        if (cleared === "which") cleared = await askAboutEmbed(sender.tab.id, link, "blurIsEmbedCleared");
        if (cleared) return true;
      }
      return false;
    })().then(sendResponse, () => sendResponse(false));
    return true;
  } else if (msg?.type === "blurResetRules") {
    resetRules(msg.host || null).then(() => sendResponse(true), () => sendResponse(false));
    return true;
  }
});

// Alt+B, Alt+A and Alt+X (see "commands" in manifest.json)
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === "toggle-element") {
    if (tab) await toggleHovered(tab.id);
    return;
  }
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
