import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const MiB = 1024 * 1024;

export const RESOURCE_BUDGETS = Object.freeze({
  maxRedirects: 5,
  localCaptureRequestBytes: 64 * MiB,
  localCaptureBodyBytes: 48 * MiB,
  cloudCaptureRequestBytes: 5.5 * MiB,
  cloudCaptureBodyBytes: 5.25 * MiB,
  hlsPlaylistBytes: 1 * MiB,
  hlsMaxDepth: 4,
  hlsMaxVariants: 24,
  hlsMaxSegments: 600,
  hlsSegmentBytes: 16 * MiB,
  hlsTotalBytes: 512 * MiB,
  hlsTimeMs: 10 * 60 * 1000,
  zipRequestBytes: 5 * MiB,
  zipMaxItems: 100,
  zipItemBytes: 512 * MiB,
  zipTotalBytes: 1024 * MiB,
  zipTimeMs: 15 * 60 * 1000,
});

const captureArraySchemas = Object.freeze({
  resources: { maxItems: 60_000, itemType: "string" },
  performanceResources: { maxItems: 5_000, itemType: "object" },
  elements: { maxItems: 60_000, itemType: "string" },
  mediaElements: { maxItems: 30_000, itemType: "object" },
  structuredMedia: { maxItems: 10_000, itemType: "object" },
});

export class ResourceLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = "ResourceLimitError";
    this.code = "RESOURCE_LIMIT";
  }
}

export function isResourceLimitError(error) {
  return error?.code === "RESOURCE_LIMIT";
}

function normalizedAddress(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/%[a-z0-9_.-]+$/i, "");
}

function isBlockedIpv4(host) {
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return true;
  }

  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export function isBlockedIpAddress(value) {
  const host = normalizedAddress(value);
  const version = isIP(host);
  if (!version) return false;
  if (version === 4) return isBlockedIpv4(host);

  const mappedIpv4 = host.match(/(?:^|:)ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  if (mappedIpv4) return isBlockedIpv4(mappedIpv4);

  return (
    host === "::" ||
    host === "::1" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    /^fe[89ab]/.test(host) ||
    host.startsWith("ff") ||
    host.startsWith("2001:db8:") ||
    host.startsWith("2001:10:") ||
    host.startsWith("2001:20:") ||
    host.startsWith("64:ff9b:")
  );
}

export function isBlockedHostname(value) {
  const host = normalizedAddress(value).replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    isBlockedIpAddress(host)
  );
}

export async function assertAllowedPublicHttpsUrl(url, options = {}) {
  const target = url instanceof URL ? url : new URL(url);
  if (target.protocol !== "https:" || target.username || target.password || isBlockedHostname(target.hostname)) {
    throw new Error("Only public HTTPS URLs are allowed");
  }

  if (isIP(normalizedAddress(target.hostname))) return target;

  const lookupImpl = options.lookupImpl || lookup;
  const addresses = await lookupImpl(target.hostname, { all: true, verbatim: true });
  if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some((entry) => isBlockedIpAddress(entry.address))) {
    throw new Error("URL resolves to a private or local network address");
  }
  return target;
}

async function fetchWithTimeout(url, init, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

export async function safeFetchPublicHttps(startUrl, init = {}, rawOptions = {}) {
  const options = typeof rawOptions === "number" ? { timeoutMs: rawOptions } : rawOptions;
  const timeoutMs = options.timeoutMs || 12_000;
  const maxRedirects = Number.isInteger(options.maxRedirects)
    ? options.maxRedirects
    : RESOURCE_BUDGETS.maxRedirects;
  const fetchImpl = options.fetchImpl || fetch;
  const lookupImpl = options.lookupImpl || lookup;
  let currentUrl = startUrl instanceof URL ? new URL(startUrl) : new URL(startUrl);
  let redirects = 0;

  while (true) {
    await assertAllowedPublicHttpsUrl(currentUrl, { lookupImpl });
    const response = await fetchWithTimeout(
      currentUrl,
      { ...init, redirect: "manual" },
      timeoutMs,
      fetchImpl,
    );

    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { response, finalUrl: currentUrl };
    }

    const location = response.headers.get("location");
    if (!location) return { response, finalUrl: currentUrl };
    if (redirects >= maxRedirects) {
      if (response.body) await response.body.cancel().catch(() => {});
      throw new Error("Too many redirects");
    }

    let nextUrl;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      if (response.body) await response.body.cancel().catch(() => {});
      throw new Error("Redirect returned an invalid URL");
    }

    if (response.body) await response.body.cancel().catch(() => {});
    await assertAllowedPublicHttpsUrl(nextUrl, { lookupImpl });
    currentUrl = nextUrl;
    redirects += 1;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertBoundedString(value, name, maxChars, required = false) {
  if (required && typeof value !== "string") throw new Error(`${name} must be a string`);
  if (value !== undefined && typeof value !== "string") throw new Error(`${name} must be a string`);
  if (typeof value === "string" && value.length > maxChars) throw new Error(`${name} is too long`);
}

function validateCaptureArray(parsedBody, name, schema) {
  const value = parsedBody[name];
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  if (value.length > schema.maxItems) throw new Error(`${name} has too many items`);

  for (const item of value) {
    if (schema.itemType === "string") {
      if (typeof item !== "string") throw new Error(`${name} must contain strings`);
      if (item.length > 16_384) throw new Error(`${name} contains an oversized URL`);
      continue;
    }

    if (!isPlainObject(item)) throw new Error(`${name} must contain objects`);
    if (Buffer.byteLength(JSON.stringify(item), "utf8") > 256 * 1024) {
      throw new Error(`${name} contains an oversized item`);
    }
  }
}

export function validateCapturePayload(payload, options = {}) {
  if (!isPlainObject(payload)) throw new Error("Capture payload must be an object");
  const unknownKeys = Object.keys(payload).filter((key) => !["url", "title", "body"].includes(key));
  if (unknownKeys.length > 0) throw new Error(`Capture payload has unknown fields: ${unknownKeys.join(", ")}`);

  assertBoundedString(payload.url, "Capture url", 4096, true);
  assertBoundedString(payload.title, "Capture title", 1000);
  assertBoundedString(payload.body, "Capture body", Number.MAX_SAFE_INTEGER, true);

  const maxBodyBytes = options.maxBodyBytes || RESOURCE_BUDGETS.localCaptureBodyBytes;
  if (Buffer.byteLength(payload.body, "utf8") > maxBodyBytes) throw new Error("Capture body is too large");

  let sourceUrl;
  try {
    sourceUrl = new URL(payload.url);
  } catch {
    throw new Error("Capture must come from a public http(s) page");
  }
  if (
    !["http:", "https:"].includes(sourceUrl.protocol) ||
    sourceUrl.username ||
    sourceUrl.password ||
    isBlockedHostname(sourceUrl.hostname)
  ) {
    throw new Error("Capture must come from a public http(s) page");
  }

  let parsedBody;
  try {
    parsedBody = JSON.parse(payload.body);
  } catch {
    throw new Error("Capture body must be valid JSON");
  }
  if (!isPlainObject(parsedBody)) throw new Error("Capture body must be a JSON object");

  assertBoundedString(parsedBody.url, "Captured page url", 4096);
  assertBoundedString(parsedBody.title, "Captured page title", 1000);
  assertBoundedString(parsedBody.html, "Captured html", 35_000_000);
  assertBoundedString(parsedBody.text, "Captured text", 2_000_000);
  assertBoundedString(parsedBody.captureMode, "Capture mode", 32);
  Object.entries(captureArraySchemas).forEach(([name, schema]) => validateCaptureArray(parsedBody, name, schema));

  for (const name of ["snapshots", "scrollSteps"]) {
    if (parsedBody[name] === undefined) continue;
    const value = Number(parsedBody[name]);
    if (!Number.isInteger(value) || value < 0 || value > 500) throw new Error(`${name} is out of range`);
  }

  return {
    sourceUrl,
    body: payload.body,
    title: parsedBody.title || payload.title || "",
    parsedBody,
  };
}

export function validateZipPayload(payload) {
  if (!isPlainObject(payload) || !Array.isArray(payload.items)) throw new Error("ZIP items must be an array");
  if (payload.items.length > RESOURCE_BUDGETS.zipMaxItems) throw new Error("Too many ZIP items");

  payload.items.forEach((item, index) => {
    if (!isPlainObject(item)) throw new Error(`ZIP item ${index + 1} must be an object`);
    assertBoundedString(item.url, `ZIP item ${index + 1} url`, 16_384, true);
    assertBoundedString(item.filename, `ZIP item ${index + 1} filename`, 512);
    assertBoundedString(item.type, `ZIP item ${index + 1} type`, 32);

    let mediaUrl;
    try {
      mediaUrl = new URL(item.url);
    } catch {
      throw new Error(`ZIP item ${index + 1} has an invalid URL`);
    }
    if (mediaUrl.protocol !== "https:" || mediaUrl.username || mediaUrl.password || isBlockedHostname(mediaUrl.hostname)) {
      throw new Error(`ZIP item ${index + 1} must use a public HTTPS URL`);
    }

    for (const dimension of ["width", "height"]) {
      if (item[dimension] === undefined) continue;
      const value = Number(item[dimension]);
      if (!Number.isFinite(value) || value < 0 || value > 100_000) {
        throw new Error(`ZIP item ${index + 1} has an invalid ${dimension}`);
      }
    }
  });
  return payload.items;
}

export function assertHlsSegmentCount(count) {
  if (!Number.isInteger(count) || count < 1) throw new Error("HLS playlist has no downloadable segments");
  if (count > RESOURCE_BUDGETS.hlsMaxSegments) throw new ResourceLimitError("HLS playlist has too many segments");
}

export function createTransferBudget({ maxBytes, maxTimeMs, label }, now = Date.now()) {
  return {
    bytes: 0,
    maxBytes,
    deadline: now + maxTimeMs,
    label,
  };
}

export function consumeTransferBudget(budget, bytes, now = Date.now()) {
  if (now > budget.deadline) throw new ResourceLimitError(`${budget.label} exceeded its time budget`);
  budget.bytes += bytes;
  if (budget.bytes > budget.maxBytes) throw new ResourceLimitError(`${budget.label} exceeded its byte budget`);
}

function minimumDeadline(budgets) {
  return Math.min(...budgets.map((budget) => budget.deadline));
}

async function nextBeforeDeadline(iterator, deadline, label) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new ResourceLimitError(`${label} exceeded its time budget`);

  let timeout;
  try {
    return await Promise.race([
      iterator.next(),
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new ResourceLimitError(`${label} exceeded its time budget`)),
          remaining,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function* boundedStream(stream, budgets, label = "Resource") {
  const activeBudgets = (Array.isArray(budgets) ? budgets : [budgets]).filter(Boolean);
  if (activeBudgets.length === 0) throw new Error("At least one transfer budget is required");
  const iterator = stream[Symbol.asyncIterator]();

  try {
    while (true) {
      const result = await nextBeforeDeadline(iterator, minimumDeadline(activeBudgets), label);
      if (result.done) break;
      const chunk = Buffer.from(result.value);
      activeBudgets.forEach((budget) => consumeTransferBudget(budget, chunk.length));
      yield chunk;
    }
  } finally {
    if (typeof iterator.return === "function") {
      try {
        await iterator.return();
      } catch {
        // The resource limit remains the actionable error.
      }
    }
  }
}
