// Sale de la clave fija del manifest: no cambia entre versiones.
export const EXTENSION_ID = "pjjnpfmcmajlggbmhhbabhnikpeolhjn";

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

export function platformName(userAgent = globalThis.navigator?.userAgent || "") {
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "macos";
  return "other";
}

export async function fetchLatestExtensionRelease(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`./extension/latest.json?t=${Date.now()}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export function sendExtensionMessage(extensionId, message, runtime = globalThis.chrome?.runtime) {
  return new Promise((resolve, reject) => {
    if (!runtime?.sendMessage || !extensionId) {
      reject(new Error("La extension no esta conectada."));
      return;
    }

    try {
      runtime.sendMessage(extensionId, message, (response) => {
        const lastError = runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message || "La extension no respondio."));
          return;
        }
        if (!response?.ok) {
          reject(new Error(response?.error || "La extension no respondio."));
          return;
        }
        resolve(response);
      });
    } catch (error) {
      reject(error);
    }
  });
}
