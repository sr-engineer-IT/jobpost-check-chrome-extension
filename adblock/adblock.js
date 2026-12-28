// Ad blocking, driven by chrome.storage.local ("adblock"): { enabled, safeSites }.
// ewe.js does the blocking. Turning it off and safe sites are allowlist filters, as in AdBlock.
// The engine is started without its telemetry, account and remote-config options, so those stay off.
const ADBLOCK_DEFAULTS = { enabled: true, safeSites: [] };

async function getAdblock() {
  const { adblock } = await chrome.storage.local.get("adblock");
  return { ...ADBLOCK_DEFAULTS, ...adblock };
}

// Must be called in the first turn of the service worker: the engine registers its listeners here
const adblockReady = EWE.start({
  name: "jobpostdate",
  version: chrome.runtime.getManifest().version,
  bundledSubscriptions: ADBLOCK_LISTS,
  bundledSubscriptionsPath: "/adblock/rules/abp",
  heavyDependenciesPath: "/adblock/heavy-dependencies.js",
}).then(async ({ errors, warnings }) => {
  errors.forEach((e) => console.error("adblock:", e));
  warnings.forEach((w) => console.warn("adblock:", w));
  for (const { url } of ADBLOCK_LISTS) {
    if (!(await EWE.subscriptions.has(url))) await EWE.subscriptions.add(url);
  }
});

// Make the engine's allowlist filters match the stored state. Runs one at a time.
let adblockChain = adblockReady;
function syncAdblock() {
  adblockChain = adblockChain.catch(() => {}).then(async () => {
    await adblockReady;
    const { enabled, safeSites } = await getAdblock();
    const wanted = new Set(safeSites.map((s) => `@@||${s}^$document`));
    if (!enabled) ["@@*", "@@*$document"].forEach((f) => wanted.add(f));
    const current = new Set((await EWE.filters.getUserFilters()).map((f) => f.text));
    const add = [...wanted].filter((f) => !current.has(f));
    const remove = [...current].filter((f) => !wanted.has(f));
    if (add.length) await EWE.filters.add(add);
    if (remove.length) await EWE.filters.remove(remove);
  });
  adblockChain.catch((err) => console.error("syncAdblock failed:", err));
  return adblockChain;
}
syncAdblock();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.adblock) syncAdblock();
});

// From the popup: reload the tab once the new state is really in effect
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "adblockReloadTab") return;
  syncAdblock().catch(() => {}).then(() => chrome.tabs.reload(msg.tabId));
});
