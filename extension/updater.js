const RELEASE_FILE = "release.json";
const CHECK_ALARM = "instakeep-local-release-check";
const CHECK_PERIOD_MINUTES = 0.5;

export function compareVersions(left, right) {
  const leftParts = String(left || "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = String(right || "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (leftParts[index] || 0) - (rightParts[index] || 0);
    if (delta !== 0) return delta > 0 ? 1 : -1;
  }
  return 0;
}

async function diskRelease() {
  const url = `${chrome.runtime.getURL(RELEASE_FILE)}?t=${Date.now()}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`release HTTP ${response.status}`);
  return response.json();
}

async function checkLocalRelease() {
  try {
    const loadedVersion = chrome.runtime.getManifest().version;
    const release = await diskRelease();
    if (compareVersions(release.version, loadedVersion) > 0) {
      chrome.runtime.reload();
      return { reloading: true, loadedVersion, diskVersion: release.version };
    }
    return { reloading: false, loadedVersion, diskVersion: release.version };
  } catch (error) {
    return { reloading: false, error: error.message };
  }
}

function ensureAlarm() {
  chrome.alarms.create(CHECK_ALARM, { periodInMinutes: CHECK_PERIOD_MINUTES });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  void checkLocalRelease();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  void checkLocalRelease();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CHECK_ALARM) void checkLocalRelease();
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (message?.type === "instakeep:status") {
    sendResponse({
      ok: true,
      version: chrome.runtime.getManifest().version,
      id: chrome.runtime.id,
      origin: sender.origin || "",
    });
    return false;
  }

  if (message?.type === "instakeep:check-local-release") {
    void checkLocalRelease().then((result) => sendResponse({ ok: true, ...result }));
    return true;
  }

  return false;
});

ensureAlarm();
void checkLocalRelease();
