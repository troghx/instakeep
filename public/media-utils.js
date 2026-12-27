// shortcut: se vacía completa al llegar al límite; pasar a LRU si una captura supera 60,000 URLs distintas.
export function memoizeByUrl(compute, limit = 60_000) {
  const cache = new Map();
  return (value) => {
    const cached = cache.get(value);
    if (cached !== undefined) return cached;
    const result = compute(value);
    if (cache.size >= limit) cache.clear();
    cache.set(value, result);
    return result;
  };
}

export function parseSrcset(value) {
  if (typeof value !== "string") return [];
  return value.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [src, descriptor = ""] = part.split(/\s+/, 2);
    const widthMatch = descriptor.match(/^(\d+)w$/i);
    const densityMatch = descriptor.match(/^(\d+(?:\.\d+)?)x$/i);
    return { src, width: widthMatch ? Number(widthMatch[1]) : 0, density: densityMatch ? Number(densityMatch[1]) : 0 };
  }).filter((resource) => resource.src);
}

export function instagramStoryContext(value) {
  try {
    const url = new URL(String(value || ""));
    if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return null;

    const highlightMatch = url.pathname.match(/^\/stories\/highlights\/(\d+)\/?$/i);
    if (highlightMatch) {
      return { reelId: `highlight:${highlightMatch[1]}`, mediaId: "", username: "" };
    }

    const storyMatch = url.pathname.match(/^\/stories\/([A-Za-z0-9._]+)(?:\/(\d+))?\/?$/i);
    if (!storyMatch) return null;
    return { reelId: "", mediaId: storyMatch[2] || "", username: storyMatch[1] };
  } catch {
    return null;
  }
}

export function instagramMediaMetadata(value) {
  try {
    const url = new URL(String(value || ""));
    const encodedMetadata = url.searchParams.get("efg");
    if (!encodedMetadata) return null;
    let base64 = encodedMetadata;
    for (let index = 0; index < 2 && /%[0-9a-f]{2}/i.test(base64); index += 1) base64 = decodeURIComponent(base64);
    base64 = base64.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64.length / 4) * 4, "=");
    return JSON.parse(atob(base64));
  } catch {
    return null;
  }
}

export function instagramTrackType(value) {
  const tag = String(instagramMediaMetadata(value)?.vencode_tag || "");
  return /(?:audio|heaac|aac)/i.test(tag) ? "audio" : "video";
}

function isMetaCdn(hostname) {
  return /(?:^|\.)(?:fbcdn\.net|cdninstagram\.com)$/i.test(hostname);
}

export function isSignedMetaMediaUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return isMetaCdn(url.hostname) && url.searchParams.has("oh");
  } catch {
    return false;
  }
}

export function mediaIdentity(value) {
  const normalized = String(value || "").trim();
  if (!normalized) return "";
  try {
    const url = new URL(normalized);
    // Meta conserva el nombre del archivo en todos los tamaños y recortes de una misma foto.
    const photoFile = isMetaCdn(url.hostname) && url.pathname.match(/\/((?:\d+_){2,}n)\.(?:jpe?g|webp|png|heic)$/i);
    if (photoFile) return `instagram-photo:${photoFile[1]}`;
    const cacheKey = url.searchParams.get("ig_cache_key");
    if (cacheKey) return `instagram:${cacheKey}`;
    const metadata = instagramMediaMetadata(normalized);
    const assetId = metadata?.xpv_asset_id || metadata?.asset_id || metadata?.video_id;
    if (assetId) return `instagram-video:${assetId}`;
    url.searchParams.delete("bytestart");
    url.searchParams.delete("byteend");
    return url.toString();
  } catch { return normalized; }
}

export function mediaPixelArea(item) {
  return Math.max(0, Number(item?.width || 0)) * Math.max(0, Number(item?.height || 0));
}

// 2 = original sin redimensionar, 1 = redimensionada o desconocida, 0 = recortada.
function metaVariantRank(value) {
  try {
    const url = new URL(value);
    if (!isMetaCdn(url.hostname)) return 1;
    const transform = `${url.pathname}_${url.searchParams.get("stp") || ""}`;
    if (/[/_]c\d+(?:\.\d+){2,}/i.test(transform)) return 0;
    return /[/_][sp]\d+x\d+/i.test(transform) ? 1 : 2;
  } catch { return 1; }
}

export function preferMediaItem(left, right) {
  const leftArea = mediaPixelArea(left);
  const rightArea = mediaPixelArea(right);
  if (leftArea && rightArea && leftArea !== rightArea) return rightArea > leftArea ? right : left;
  const rankDelta = metaVariantRank(right?.url) - metaVariantRank(left?.url);
  if (rankDelta) return rankDelta > 0 ? right : left;
  if (leftArea !== rightArea) return rightArea > leftArea ? right : left;
  const bitrateDelta = Number(right?.bitrate || 0) - Number(left?.bitrate || 0);
  return bitrateDelta > 0 ? right : left;
}

export function qualityResultScore(result) {
  const pixels = Number(result?.probe?.width || 0) * Number(result?.probe?.height || 0);
  const bitrate = Number(result?.probe?.bitrate || result?.candidate?.bitrate || 0);
  const bytes = Number(result?.probe?.contentLength || 0);
  return pixels * 1_000_000 + bitrate * 1_000 + Math.min(bytes, 999_999_999) + Number(result?.candidate?.priority || 0) - Number(result?.index || 0);
}

export function appendCategoryButtonContent(button, label, count) {
  const labelNode = button.ownerDocument.createElement("span");
  labelNode.textContent = String(label ?? "");

  const countNode = button.ownerDocument.createElement("span");
  countNode.className = "cat-count";
  countNode.textContent = String(count);

  button.replaceChildren(labelNode, countNode);
}

// Instagram y Facebook firman sus enlaces con la fecha de caducidad en `oe` (segundos, en hexadecimal).
export function linkExpiry(value) {
  try {
    const url = new URL(value);
    if (!/(?:^|\.)(?:fbcdn\.net|cdninstagram\.com)$/i.test(url.hostname)) return 0;
    const seconds = url.searchParams.get("oe") || "";
    return /^[\da-f]{8}$/i.test(seconds) ? Number.parseInt(seconds, 16) * 1000 : 0;
  } catch {
    return 0;
  }
}
