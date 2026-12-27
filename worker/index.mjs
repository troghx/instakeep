import path from "node:path";
import {
  RESOURCE_BUDGETS,
  assertAllowedPublicHttpsUrl,
  assertHlsSegmentCount,
  safeFetchPublicHttps,
} from "../shared/security.mjs";

const mediaRequestHeaders = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome Safari",
  accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,video/*,*/*;q=0.8",
  "accept-language": "es-ES,es;q=0.9,en;q=0.8",
};

function jsonResponse(status, payload) {
  return Response.json(payload, { status, headers: { "cache-control": "no-store" } });
}

function sanitizeFilename(value, fallback) {
  const clean = String(value || "")
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return clean || fallback;
}

function hasMediaExtension(value) {
  return /\.(avif|gif|jpe?g|m3u8?|m4v|mov|mp4|png|webm|webp)(?:$|[?#])/i.test(value);
}

function extensionFromContentType(contentType) {
  const lower = String(contentType || "").toLowerCase();
  if (lower.includes("video/mp4")) return ".mp4";
  if (lower.includes("video/webm")) return ".webm";
  if (lower.includes("video/quicktime")) return ".mov";
  if (lower.includes("video/mp2t")) return ".ts";
  if (lower.includes("image/webp")) return ".webp";
  if (lower.includes("image/png")) return ".png";
  if (lower.includes("image/jpeg")) return ".jpg";
  return "";
}

function mediaHeadersForUrl(url, extra = {}) {
  const headers = { ...mediaRequestHeaders, ...extra };
  if (url.hostname.toLowerCase().endsWith(".onlyfans.com")) headers.referer = "https://onlyfans.com/";
  return headers;
}

function isHlsPlaylistUrl(url) {
  return /\.(m3u8?|m3u)(?:$|[?#])/i.test(url.pathname);
}

function isHlsContentResponse(contentType, finalUrl) {
  const cleanType = String(contentType || "").toLowerCase();
  return (
    cleanType.includes("mpegurl") ||
    cleanType.includes("vnd.apple.mpegurl") ||
    cleanType.includes("application/x-mpegurl") ||
    isHlsPlaylistUrl(finalUrl)
  );
}

function isMediaContentResponse(contentType, finalUrl) {
  return (
    contentType.startsWith("image/") ||
    contentType.startsWith("video/") ||
    isHlsContentResponse(contentType, finalUrl) ||
    (contentType === "application/octet-stream" && hasMediaExtension(finalUrl.pathname))
  );
}

function contentLengthFromHeaders(headers) {
  const contentRange = headers.get("content-range") || "";
  const rangeMatch = contentRange.match(/\/(\d+)$/);
  if (rangeMatch) return Number.parseInt(rangeMatch[1], 10);

  const contentLength = headers.get("content-length");
  return contentLength ? Number.parseInt(contentLength, 10) : 0;
}

async function fetchMediaProbe(mediaUrl, method, options = {}) {
  const { response: upstream, finalUrl } = await safeFetchPublicHttps(mediaUrl, {
    method,
    headers: mediaHeadersForUrl(mediaUrl, method === "GET" && options.range ? { range: "bytes=0-2047" } : {}),
  });

  const contentType = (upstream.headers.get("content-type") || "application/octet-stream")
    .split(";")[0]
    .toLowerCase();
  const isMediaContent = isMediaContentResponse(contentType, finalUrl);
  const contentLength = contentLengthFromHeaders(upstream.headers);

  if (method === "GET" && upstream.body) upstream.body.cancel().catch(() => {});

  if (!upstream.ok || !isMediaContent) {
    return {
      ok: false,
      status: upstream.status || 502,
      contentType,
      error: !isMediaContent ? `URL did not return image/video content (${contentType})` : "",
    };
  }

  return {
    ok: true,
    url: finalUrl.toString(),
    status: upstream.status,
    contentType,
    contentLength: Number.isFinite(contentLength) ? contentLength : 0,
    method,
  };
}

async function readResponseText(response, maxBytes = RESOURCE_BUDGETS.hlsPlaylistBytes) {
  if (!response.body) return "";
  const chunks = [];
  let total = 0;

  for await (const rawChunk of response.body) {
    const chunk = Buffer.from(rawChunk);
    total += chunk.length;
    if (total > maxBytes) throw new Error("Playlist is too large");
    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

function parseHlsAttributes(value) {
  const attrs = {};
  const pattern = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/gi;
  for (const match of value.matchAll(pattern)) {
    attrs[match[1].toUpperCase()] = match[2].replace(/^"|"$/g, "");
  }
  return attrs;
}

function hlsResolutionHasBlocked540(value) {
  const match = String(value || "").match(/^(\d{2,5})x(\d{2,5})$/i);
  return Boolean(match && (Number(match[1]) === 540 || Number(match[2]) === 540));
}

function nextHlsUri(lines, startIndex) {
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line && !line.startsWith("#")) return line;
  }
  return "";
}

async function fetchHlsPlaylist(playlistUrl) {
  const { response, finalUrl } = await safeFetchPublicHttps(
    playlistUrl,
    { headers: mediaHeadersForUrl(playlistUrl) },
    20000,
  );
  const contentType = response.headers.get("content-type") || "application/octet-stream";
  if (!response.ok || !response.body) throw new Error(`HLS playlist returned ${response.status || "an error"}`);
  const text = await readResponseText(response);
  if (!text.includes("#EXTM3U")) throw new Error(`URL did not return an HLS playlist (${contentType})`);
  return { text, finalUrl };
}

async function resolveHlsPlaylist(playlistUrl, playlistText, depth = 0) {
  if (depth > RESOURCE_BUDGETS.hlsMaxDepth) throw new Error("HLS playlist has too many nested variants");
  if (!playlistText.includes("#EXTM3U")) throw new Error("URL did not return an HLS playlist");

  const lines = playlistText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    if (!line.startsWith("#EXT-X-KEY")) continue;
    const attrs = parseHlsAttributes(line);
    const method = String(attrs.METHOD || "NONE").toUpperCase();
    if (method && method !== "NONE") throw new Error("HLS cifrado o protegido: no lo descargo.");
  }

  if (lines.some((line) => line.startsWith("#EXT-X-BYTERANGE"))) {
    throw new Error("HLS con BYTERANGE no soportado en esta version.");
  }

  const variants = [];
  lines.forEach((line, index) => {
    if (!line.startsWith("#EXT-X-STREAM-INF")) return;
    const attrs = parseHlsAttributes(line);
    const uri = nextHlsUri(lines, index);
    if (!uri) return;
    variants.push({
      url: new URL(uri, playlistUrl).toString(),
      bandwidth: Number(attrs.BANDWIDTH || attrs["AVERAGE-BANDWIDTH"] || 0),
      resolution: attrs.RESOLUTION || "",
    });
  });

  if (variants.length > RESOURCE_BUDGETS.hlsMaxVariants) {
    throw new Error("HLS playlist has too many variants");
  }

  if (variants.length > 0) {
    const eligible = variants
      .filter((variant) => !hlsResolutionHasBlocked540(variant.resolution))
      .sort((a, b) => b.bandwidth - a.bandwidth);
    if (eligible.length === 0) throw new Error("Todas las variantes HLS disponibles tienen una dimension 540.");

    const selectedUrl = new URL(eligible[0].url);
    const selected = await fetchHlsPlaylist(selectedUrl);
    return resolveHlsPlaylist(selected.finalUrl, selected.text, depth + 1);
  }

  const parts = [];
  let isFragmentedMp4 = false;

  lines.forEach((line) => {
    if (line.startsWith("#EXT-X-MAP")) {
      const attrs = parseHlsAttributes(line);
      if (attrs.URI) {
        parts.push(new URL(attrs.URI, playlistUrl).toString());
        isFragmentedMp4 = true;
      }
      return;
    }

    if (line.startsWith("#")) return;
    const partUrl = new URL(line, playlistUrl).toString();
    parts.push(partUrl);
    if (/\.(m4s|mp4)(?:$|[?#])/i.test(partUrl)) isFragmentedMp4 = true;
  });

  assertHlsSegmentCount(parts.length);

  return {
    parts,
    contentType: isFragmentedMp4 ? "video/mp4" : "video/mp2t",
  };
}

async function resolveHlsFromResponse(manifestUrl, response) {
  const manifestText = await readResponseText(response);
  return resolveHlsPlaylist(manifestUrl, manifestText);
}

function hlsSegmentLooksValid(contentType, finalUrl) {
  const cleanType = String(contentType || "").split(";")[0].toLowerCase();
  if (cleanType.startsWith("video/")) return true;
  if (cleanType === "application/octet-stream") return true;
  if (/\.(ts|m4s|mp4)(?:$|[?#])/i.test(finalUrl.pathname)) return true;
  return !cleanType.startsWith("text/") && !cleanType.includes("json") && !cleanType.includes("mpegurl");
}

async function handleProbeRequest(request) {
  if (request.method !== "GET") return jsonResponse(405, { ok: false, error: "Method not allowed" });
  const requestUrl = new URL(request.url);
  const raw = requestUrl.searchParams.get("url");
  if (!raw) return jsonResponse(400, { ok: false, error: "Missing url parameter" });

  let mediaUrl;
  try {
    mediaUrl = new URL(raw);
  } catch {
    return jsonResponse(400, { ok: false, error: "Invalid media URL" });
  }

  try {
    await assertAllowedPublicHttpsUrl(mediaUrl);
    const headProbe = await fetchMediaProbe(mediaUrl, "HEAD");
    if (headProbe.ok) return jsonResponse(200, headProbe);
    const rangeProbe = await fetchMediaProbe(mediaUrl, "GET", { range: true });
    if (rangeProbe.ok) return jsonResponse(200, rangeProbe);
    const getProbe = await fetchMediaProbe(mediaUrl, "GET");
    return jsonResponse(200, getProbe);
  } catch (error) {
    return jsonResponse(200, { ok: false, error: `Could not probe media: ${error.message}` });
  }
}

// El reproductor pide el video por pedazos para poder adelantarlo.
function rangeHeader(range) {
  return /^bytes=\d*-\d*$/.test(range || "") ? { range } : {};
}

async function handleDownloadRequest(request) {
  if (request.method !== "GET") return jsonResponse(405, { ok: false, error: "Method not allowed" });
  const requestUrl = new URL(request.url);
  const raw = requestUrl.searchParams.get("url");
  if (!raw) return jsonResponse(400, { error: "Missing url parameter" });

  let mediaUrl;
  try {
    mediaUrl = new URL(raw);
  } catch {
    return jsonResponse(400, { error: "Invalid media URL" });
  }

  let upstream;
  let finalUrl;
  try {
    await assertAllowedPublicHttpsUrl(mediaUrl);
    const result = await safeFetchPublicHttps(mediaUrl, { headers: mediaHeadersForUrl(mediaUrl, rangeHeader(request.headers.get("range"))) });
    upstream = result.response;
    finalUrl = result.finalUrl;
  } catch (error) {
    return jsonResponse(502, { error: `Could not fetch media: ${error.message}` });
  }

  const contentType = upstream.headers.get("content-type") || "application/octet-stream";
  const cleanContentType = contentType.split(";")[0].toLowerCase();

  const isHlsPart = requestUrl.searchParams.has("part");
  if (!isHlsPart && isHlsContentResponse(cleanContentType, finalUrl)) {
    if (!upstream.ok || !upstream.body) {
      return jsonResponse(upstream.status || 502, { error: `CDN returned ${upstream.status || "an error"}` });
    }

    try {
      // El navegador baja y une los segmentos: un Worker sólo puede abrir ~50 conexiones por petición.
      const { parts, contentType: partsType } = await resolveHlsFromResponse(finalUrl, upstream);
      return jsonResponse(200, { hls: { parts, contentType: partsType } });
    } catch (error) {
      return jsonResponse(400, { error: error.message });
    }
  }

  const isMediaContent = isHlsPart
    ? hlsSegmentLooksValid(cleanContentType, finalUrl)
    : isMediaContentResponse(cleanContentType, finalUrl);
  if (!isMediaContent) return jsonResponse(400, { error: `URL did not return image/video content (${contentType})` });
  if (!upstream.ok || !upstream.body) {
    return jsonResponse(upstream.status || 502, { error: `CDN returned ${upstream.status || "an error"}` });
  }

  const requestedName = requestUrl.searchParams.get("filename");
  const pathExt = path.extname(mediaUrl.pathname);
  const typeExt = extensionFromContentType(contentType);
  const ext = pathExt || typeExt;
  const baseName = sanitizeFilename(requestedName, `instagram-media${ext}`);
  const filename = path.extname(baseName) ? baseName : `${baseName}${ext}`;
  const headers = {
    "content-type": contentType,
    "content-disposition": `attachment; filename="${filename.replace(/"/g, "")}"`,
  };
  const contentLength = upstream.headers.get("content-length");
  if (contentLength) headers["content-length"] = contentLength;
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) headers["content-range"] = contentRange;

  return new Response(upstream.body, { status: contentRange ? 206 : 200, headers });
}

const routes = {
  "/api/download": handleDownloadRequest,
  "/api/probe": handleProbeRequest,
};

export default {
  fetch(request) {
    // El proxy es sólo para la app: sin esto, cualquier sitio podría usarlo.
    if (request.headers.get("sec-fetch-site") === "cross-site") return jsonResponse(403, { error: "Forbidden" });
    const handler = routes[new URL(request.url).pathname];
    return handler ? handler(request) : jsonResponse(404, { error: "Not found" });
  },
};
