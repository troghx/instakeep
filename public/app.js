import {
  appendCategoryButtonContent,
  instagramMediaMetadata,
  instagramStoryContext,
  instagramTrackType,
  isSignedMetaMediaUrl,
  linkExpiry,
  mediaIdentity as computeMediaIdentity,
  memoizeByUrl,
  parseSrcset,
  preferMediaItem,
  qualityResultScore,
} from "./media-utils.js";
import {
  EXTENSION_ID,
  compareVersions,
  fetchLatestExtensionRelease,
  platformName,
  sendExtensionMessage,
} from "./extension-client.js";
import { mergeTracks } from "./mp4.js";
import { joinParts, zipDownloads } from "./zip.js";

const MEDIA_EXTENSIONS = /\.(avif|gif|hei[cf]|jpe?g|m3u8?|m4v|mov|mp4|png|webm|webp)(?:$|[?#])/i;
const VIDEO_EXTENSIONS = /\.(m3u8?|m4v|mov|mp4|webm)(?:$|[?#])/i;
const IMAGE_EXTENSIONS = /\.(avif|gif|hei[cf]|jpe?g|png|webp)(?:$|[?#])/i;
const KNOWN_MEDIA_HOSTS = [
  "cdninstagram.com",
  "fbcdn.net",
  "twimg.com",
  "tiktokcdn.com",
  "tiktokv.com",
  "muscdn.com",
  "redd.it",
  "redditmedia.com",
  "pinimg.com",
  "licdn.com",
  "sc-cdn.net",
  "ytimg.com",
  "cdn.discordapp.com",
  "media.discordapp.net",
  "media.tumblr.com",
];
const SIZE_QUERY_PARAMS = ["w", "h", "width", "height", "resize", "crop", "fit", "size"];

const elements = {
  sourceInput: document.querySelector("#source-input"),
  parseSource: document.querySelector("#parse-source"),
  loadCapture: document.querySelector("#load-capture"),
  upgradeQuality: document.querySelector("#upgrade-quality"),
  downloadLarge: document.querySelector("#download-large"),
  downloadReport: document.querySelector("#download-report"),
  copyAll: document.querySelector("#copy-all"),
  clearAll: document.querySelector("#clear-all"),
  actionRow: document.querySelector(".action-row"),
  message: document.querySelector("#message"),
  gallery: document.querySelector("#gallery"),
  galleryToolbar: document.querySelector("#gallery-toolbar"),
  galleryStats: document.querySelector("#gallery-stats"),
  galleryEmpty: document.querySelector("#gallery-empty"),
  filterChips: document.querySelectorAll(".filter-chip[data-filter-group]"),
  galleryModeChips: document.querySelectorAll("[data-gallery-mode]"),
  selectionSummary: document.querySelector("#selection-summary"),
  selectVisible: document.querySelector("#select-visible"),
  clearSelection: document.querySelector("#clear-selection"),
  resultsCount: document.querySelector("#results-count"),
  template: document.querySelector("#media-card-template"),
  viewer: document.querySelector("#media-viewer"),
  viewerStage: document.querySelector("#viewer-stage"),
  viewerCaption: document.querySelector("#viewer-caption"),
  viewerExpiry: document.querySelector("#viewer-expiry"),
  appUpdate: document.querySelector("#app-update"),
  viewerClose: document.querySelector("#viewer-close"),
  viewerPrev: document.querySelector("#viewer-prev"),
  viewerNext: document.querySelector("#viewer-next"),
  viewerZoomValue: document.querySelector("#viewer-zoom-value"),
  viewerZoomOut: document.querySelector("#viewer-zoom-out"),
  viewerZoomReset: document.querySelector("#viewer-zoom-reset"),
  viewerZoomIn: document.querySelector("#viewer-zoom-in"),
  viewerOriginal: document.querySelector("#viewer-original"),
  viewerCopyUrl: document.querySelector("#viewer-copy-url"),
  fileDropZone: document.querySelector("#file-drop-zone"),
  chooseHtml: document.querySelector("#choose-html"),
  chooseScreenshot: document.querySelector("#choose-screenshot"),
  fileInputHtml: document.querySelector("#file-input-html"),
  fileInputImage: document.querySelector("#file-input-image"),
  categoryControl: document.querySelector("#category-control"),
  categoryTrigger: document.querySelector("#category-trigger"),
  categoryRail: document.querySelector("#category-rail"),
  categoryPopover: document.querySelector("#category-popover"),
  gallerySearch: document.querySelector("#gallery-search"),
  themeToggle: document.querySelector("#theme-toggle"),
  extensionCenter: document.querySelector("#extension-center"),
  extensionStatus: document.querySelector("#extension-status"),
  extensionVersion: document.querySelector("#extension-version"),
  extensionInstaller: document.querySelector("#extension-installer"),
  extensionZip: document.querySelector("#extension-zip"),
  extensionCheck: document.querySelector("#extension-check"),
  extensionHint: document.querySelector("#extension-hint"),
};

const THEME_STORAGE_KEY = "instakeep-theme";

function applyTheme(theme, { persist = true } = {}) {
  const nextTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = nextTheme;
  const nextLabel = nextTheme === "dark" ? "Cambiar a modo claro" : "Cambiar a modo oscuro";
  if (elements.themeToggle) {
    elements.themeToggle.setAttribute("aria-label", nextLabel);
    elements.themeToggle.title = nextLabel;
    elements.themeToggle.setAttribute("aria-pressed", String(nextTheme === "dark"));
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch {
      // The theme still works for this session when storage is unavailable.
    }
  }
}

applyTheme(document.documentElement.dataset.theme, { persist: false });
elements.themeToggle?.addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});

const EXTENSION_UPDATE_COMMANDS = {
  windows: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://instakeep.troghx.workers.dev/extension/install-windows.ps1 | iex"',
  macos: "curl -fsSL https://instakeep.troghx.workers.dev/extension/install-macos.command | bash",
};

let latestExtensionRelease = null;

function setExtensionState(state, status, version = "") {
  elements.extensionCenter?.setAttribute("data-state", state);
  if (elements.extensionStatus) elements.extensionStatus.textContent = status;
  if (elements.extensionVersion) elements.extensionVersion.textContent = version;
}

async function refreshExtensionStatus({ requestReload = false } = {}) {
  setExtensionState("checking", "Comprobando…");
  elements.extensionCheck?.setAttribute("disabled", "");
  try {
    latestExtensionRelease = await fetchLatestExtensionRelease();
    if (elements.extensionZip) elements.extensionZip.href = latestExtensionRelease.downloadUrl;
    const messageType = requestReload ? "instakeep:check-local-release" : "instakeep:status";
    try {
      const installed = await sendExtensionMessage(EXTENSION_ID, { type: messageType });
      const installedVersion = installed.loadedVersion || installed.version || "—";
      if (installed.reloading) {
        setExtensionState("updating", "Recargando la actualización…", `${installedVersion} → ${installed.diskVersion}`);
        setTimeout(() => void refreshExtensionStatus(), 1200);
      } else if (compareVersions(latestExtensionRelease.version, installedVersion) > 0) {
        setExtensionState("updating", "Actualización pendiente", `${installedVersion} → ${latestExtensionRelease.version}`);
      } else {
        setExtensionState("ready", "Lista y al día", `v${installedVersion}`);
      }
    } catch {
      setExtensionState("missing", "No detectada", `Última: v${latestExtensionRelease.version}`);
    }
  } catch {
    setExtensionState("error", "No pude consultar la versión", "");
  } finally {
    elements.extensionCheck?.removeAttribute("disabled");
  }
}

elements.extensionInstaller?.addEventListener("click", async () => {
  const platform = platformName();
  const command = EXTENSION_UPDATE_COMMANDS[platform];
  if (!command) {
    elements.extensionHint.textContent = "Usa el ZIP manual y carga la carpeta desde las extensiones del navegador.";
    return;
  }
  try {
    await navigator.clipboard.writeText(command);
    elements.extensionInstaller.textContent = "Comando copiado";
    elements.extensionHint.textContent = platform === "windows"
      ? "Pégalo en PowerShell para actualizar una vez. No instala tareas."
      : "Pégalo en Terminal para actualizar una vez. No instala tareas.";
    setTimeout(() => { elements.extensionInstaller.textContent = "Actualizar extensión"; }, 1800);
  } catch {
    elements.extensionHint.textContent = command;
  }
});

elements.extensionCheck?.addEventListener("click", () => void refreshExtensionStatus({ requestReload: true }));
document.addEventListener("click", (event) => {
  if (elements.extensionCenter?.open && !elements.extensionCenter.contains(event.target)) {
    elements.extensionCenter.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && elements.extensionCenter?.open) elements.extensionCenter.open = false;
});
void refreshExtensionStatus();

const GALLERY_VIRTUALIZE_AT = 96;
const GALLERY_OVERSCAN_ROWS = 3;
const GALLERY_WINDOW_ROW_STEP = 2;
const GALLERY_LAZY_ROOT_MARGIN = "300px 0px";
const GALLERY_IMMEDIATE_LOAD_MARGIN = 220;
const GALLERY_EAGER_MEDIA_COUNT = 10;
const GALLERY_CARD_CACHE_LIMIT = 420;
const PREVIEW_MAX_DIMENSION = 720;

let currentItems = [];
let cleanGalleryItems = [];
let completeGalleryItems = [];
let lastGalleryReport = [];
let galleryViewItems = [];
let selectedItemKeys = new Set();
let galleryMode = "clean";
let galleryRenderRequest = 0;
let galleryRenderVersion = 0;
let galleryWindowSignature = "";
let galleryControlsRequest = 0;
let gallerySelectionRequest = 0;
let lazyMediaObserver = null;
let galleryCardCache = new Map();
let galleryCardCacheVersion = 0;
let galleryActiveCardKeys = new Set();
let activeAuditId = 0;
let activeResolveId = 0;
const loadedGalleryMediaSources = new Set();
const failedGalleryMediaSources = new Set();
const galleryFilters = {
  type: "all",
  orientation: "all",
  quality: "all",
  category: "all",
  search: "",
};
let viewerState = {
  item: null,
  index: -1,
  media: null,
  frame: null,
  items: [],
  zoom: 1,
  fitScale: 1,
  x: 0,
  y: 0,
  fit: true,
  pan: null,
  suppressClick: false,
  returnFocus: null,
};
const dimensionProbeCache = new Map();
const isLocalServerMode = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
const isGitHubPagesMode = window.location.hostname.endsWith(".github.io");
const hasServerApi = isLocalServerMode || (!isGitHubPagesMode && /^https?:$/.test(window.location.protocol));
const isStaticPagesMode = !hasServerApi;
function setMessage(text, isError = false) {
  elements.message.textContent = text;
  elements.message.classList.toggle("error", isError);
}

function yieldToBrowser() {
  if (typeof scheduler !== "undefined" && typeof scheduler.yield === "function") {
    return scheduler.yield();
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function yieldToPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function scheduleGalleryControlsUpdate() {
  if (galleryControlsRequest) return;
  galleryControlsRequest = requestAnimationFrame(() => {
    galleryControlsRequest = 0;
    updateGalleryControls();
  });
}

function needsLocalServer(action) {
  if (hasServerApi) return false;
  setMessage(
    `${action} necesita backend: usa npm start en local o abre la version publicada. GitHub Pages no puede recibir capturas ni actuar como proxy.`,
    true,
  );
  return true;
}

const entityDecoder = document.createElement("textarea");
const decodeEntity = memoizeByUrl((entity) => {
  entityDecoder.innerHTML = entity;
  return entityDecoder.value;
});
const mediaIdentity = memoizeByUrl(computeMediaIdentity);

function normalizeEscapes(value) {
  const text = String(value || "");
  if (!/[&\\]/.test(text)) return text;
  // Solo entidades cerradas con ";": en una URL, "&copy=1" es un parámetro y no "©=1".
  return text
    .replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, decodeEntity)
    .replace(/\\u0026/g, "&")
    .replace(/\\u003d/g, "=")
    .replace(/\\u0025/g, "%")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&");
}

function normalizeUrl(value) {
  const raw = normalizeEscapes(value).trim().replace(/[),.;\]}]+$/g, "");
  try {
    return new URL(raw).toString();
  } catch {
    return "";
  }
}

function isTwitterGalleryMediaUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (host === "pbs.twimg.com") return /^\/media\//i.test(url.pathname);
    if (host === "video.twimg.com") return MEDIA_EXTENSIONS.test(`${url.pathname}${url.search}`);
    return false;
  } catch {
    return false;
  }
}

function isTwitterOriginalGalleryMediaUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.hostname.toLowerCase() === "pbs.twimg.com" &&
      /^\/media\//i.test(url.pathname) &&
      (url.searchParams.get("name") || "").toLowerCase() === "orig"
    );
  } catch {
    return false;
  }
}

function normalizeTwitterMediaUrl(value, preferredName = "orig") {
  const normalized = normalizeUrl(value);
  if (!normalized) return "";

  try {
    const url = new URL(normalized);
    if (url.hostname.toLowerCase() === "pbs.twimg.com" && /^\/media\//i.test(url.pathname)) {
      const extensionMatch = url.pathname.match(/^\/media\/([^/.?#]+)\.(jpe?g|png|webp|gif)$/i);
      if (extensionMatch) {
        url.pathname = `/media/${extensionMatch[1]}`;
        if (!url.searchParams.has("format")) {
          url.searchParams.set("format", extensionMatch[2].toLowerCase().replace("jpeg", "jpg"));
        }
      }
      url.searchParams.set("name", preferredName);
    }
    return url.toString();
  } catch {
    return normalized;
  }
}

function normalizeInstagramPreviewUrl(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) return "";

  try {
    const url = new URL(normalized);
    if (
      inferMediaType(url.toString()) !== "image" ||
      (!hostMatches(url.hostname, "cdninstagram.com") && !hostMatches(url.hostname, "fbcdn.net"))
    ) {
      return normalized;
    }
    // Meta CDN URLs are signed. Changing stp/path sizing keeps the old signature
    // and turns an otherwise valid image into a 403 response.
    if (isSignedMetaMediaUrl(normalized)) return normalized;

    let changed = false;
    const previewSize = `${PREVIEW_MAX_DIMENSION}x${PREVIEW_MAX_DIMENSION}`;
    const sizeToken = /(^|[/_-])([sp])(\d{3,5})x(\d{3,5})(?=[/_-]|$)/gi;
    url.pathname = url.pathname.replace(sizeToken, (match, prefix, type, width, height) => {
      if (Math.max(Number(width), Number(height)) <= PREVIEW_MAX_DIMENSION) return match;
      changed = true;
      return `${prefix}${type}${previewSize}`;
    });

    const stp = url.searchParams.get("stp");
    if (stp) {
      const nextStp = stp.replace(/(^|_)([sp])(\d{3,5})x(\d{3,5})(?=_|$)/gi, (match, prefix, type, width, height) => {
        if (Math.max(Number(width), Number(height)) <= PREVIEW_MAX_DIMENSION) return match;
        return `${prefix}${type}${previewSize}`;
      });
      if (nextStp !== stp) {
        url.searchParams.set("stp", nextStp);
        changed = true;
      }
    }

    ["w", "width", "h", "height"].forEach((param) => {
      const value = Number(url.searchParams.get(param) || 0);
      if (value > PREVIEW_MAX_DIMENSION) {
        url.searchParams.set(param, String(PREVIEW_MAX_DIMENSION));
        changed = true;
      }
    });

    return changed ? url.toString() : normalized;
  } catch {
    return normalized;
  }
}

function displayPreviewUrl(value) {
  const normalized = normalizeUrl(value);
  if (!normalized) return "";

  try {
    const url = new URL(normalized);
    if (url.hostname.toLowerCase() === "pbs.twimg.com" && /^\/media\//i.test(url.pathname)) {
      return normalizeTwitterMediaUrl(url.toString(), "small");
    }
    const instagramPreview = normalizeInstagramPreviewUrl(url.toString());
    if (instagramPreview !== normalized) return instagramPreview;
  } catch {
    // Keep the original URL below.
  }

  return normalized;
}

const canonicalMediaUrl = memoizeByUrl((value) => {
  const normalized = normalizeUrl(value);
  if (!normalized) return "";

  try {
    const url = new URL(normalized);
    if (isTwitterGalleryMediaUrl(url.toString())) {
      return normalizeTwitterMediaUrl(url.toString());
    }
    if (url.searchParams.has("bytestart") || url.searchParams.has("byteend")) {
      url.searchParams.delete("bytestart");
      url.searchParams.delete("byteend");
    }
    return url.toString();
  } catch {
    return normalized;
  }
});

function hostMatches(hostname, root) {
  const host = hostname.toLowerCase();
  return host === root || host.endsWith(`.${root}`);
}

function isKnownMediaHost(hostname) {
  return KNOWN_MEDIA_HOSTS.some((root) => hostMatches(hostname, root)) || isOnlyFansMediaHost(hostname);
}

function isOnlyFansMediaHost(hostname) {
  const host = hostname.toLowerCase();
  return host === "thumbs.onlyfans.com" || /^cdn\d*\.onlyfans\.com$/i.test(host);
}

function isOnlyFansFullMediaUrl(value) {
  try {
    const url = new URL(value);
    return /^cdn\d*\.onlyfans\.com$/i.test(url.hostname) && /^\/files\//i.test(url.pathname);
  } catch {
    return false;
  }
}

function isOnlyFansThumbnailUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.hostname.toLowerCase() === "thumbs.onlyfans.com" ||
      /\/thumbs\//i.test(url.pathname) ||
      /(?:^|\/)(?:avatar|header)\.(?:jpe?g|png|webp)$/i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

const dimensionsFromUrl = memoizeByUrl((value) => {
  const raw = String(value || "");
  const dimensionMatch = raw.match(/(?:^|[\/_?=&.-])(?:s|p)?(\d{2,5})x(\d{2,5})(?:[_./&-]|$)/i);
  if (dimensionMatch) {
    return {
      width: Number(dimensionMatch[1]),
      height: Number(dimensionMatch[2]),
    };
  }

  const shrinkMatch = raw.match(/shrink_(\d{2,5})_(\d{2,5})/i);
  if (shrinkMatch) {
    return {
      width: Number(shrinkMatch[1]),
      height: Number(shrinkMatch[2]),
    };
  }

  const squareCropMatch = raw.match(/(?:^|\/)c(\d{2,5})(?:\/|_|$)/i);
  if (squareCropMatch) {
    const size = Number(squareCropMatch[1]);
    return { width: size, height: size };
  }

  return { width: 0, height: 0 };
});

function isLikelySmallThumbnailUrl(value) {
  try {
    const url = new URL(value);
    if (isOnlyFansThumbnailUrl(value)) return true;
    return /(?:^|[\/_.-])(?:avatar|header|icon|logo|thumb|thumbnail|tiny)(?:[\/_.-]|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

function inferMediaType(url) {
  if (VIDEO_EXTENSIONS.test(url)) return "video";
  if (IMAGE_EXTENSIONS.test(url)) return "image";
  if (/video|\/v\/|\/o1\/|mime_type=video|content_type=video|video_id|vencode_tag|xpvds|dash|mpegurl|m3u8/i.test(url)) return "video";
  return "image";
}

function upgradeMediaUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return value;
  }

  if (isTwitterGalleryMediaUrl(url.toString())) {
    return normalizeTwitterMediaUrl(url.toString());
  }

  if (hostMatches(url.hostname, "pinimg.com")) {
    url.pathname = url.pathname.replace(/^\/(?:\d+x|originals|736x|564x|474x|236x)\//, "/originals/");
  }

  return url.toString();
}

function addQualityCandidate(candidates, value, reason, priority = 0) {
  const url = normalizeUrl(value);
  if (!url || !isLikelyMediaUrl(url)) return;
  candidates.push({ url, reason, priority });
}

function addUrlVariant(candidates, sourceUrl, reason, priority, mutate) {
  try {
    const url = new URL(sourceUrl);
    mutate(url);
    addQualityCandidate(candidates, url.toString(), reason, priority);
  } catch {
    // Ignore malformed variants.
  }
}

function uniqueQualityCandidates(candidates) {
  const seen = new Map();
  candidates.forEach((candidate) => {
    const key = candidate.url;
    const previous = seen.get(key);
    if (previous?.reason === "actual") {
      previous.priority = Math.max(previous.priority, candidate.priority);
      return;
    }
    if (!previous || candidate.priority > previous.priority) seen.set(key, candidate);
  });
  return [...seen.values()].sort((a, b) => b.priority - a.priority);
}

function addTwitterQualityCandidates(candidates, current) {
  ["orig", "large", "medium", "small"].forEach((name, index) => {
    addUrlVariant(candidates, current, `x:${name}`, 80 - index, (url) => {
      url.searchParams.set("name", name);
    });
  });
}

function addPinterestQualityCandidates(candidates, current) {
  ["originals", "1200x", "736x", "564x"].forEach((size, index) => {
    addUrlVariant(candidates, current, `pinterest:${size}`, 78 - index, (url) => {
      url.pathname = url.pathname.replace(/^\/(?:\d+x|originals|736x|564x|474x|236x)\//, `/${size}/`);
    });
  });
}

function addInstagramQualityCandidates(candidates, current) {
  addUrlVariant(candidates, current, "cdn:path-sin-miniatura", 70, (url) => {
    url.pathname = url.pathname
      .replace(/\/s\d+x\d+\//gi, "/")
      .replace(/\/c[\d.]+[a-z]?\//gi, "/");
  });

  addUrlVariant(candidates, current, "cdn:path-1080", 68, (url) => {
    url.pathname = url.pathname.replace(/\/s\d+x\d+\//gi, "/s1080x1080/");
  });

  try {
    const url = new URL(current);
    const stp = url.searchParams.get("stp");
    if (!stp) return;

    const highStp = stp
      .replace(/(^|_)s\d+x\d+/gi, "$1p1080x1080")
      .replace(/(^|_)p\d+x\d+/gi, "$1p1080x1080")
      .replace(/(^|_)e\d+/gi, "$1e35");
    addUrlVariant(candidates, current, "cdn:stp-1080", 74, (variant) => {
      variant.searchParams.set("stp", highStp);
    });

    const cleanStp = highStp.replace(/(^|_)sh[\d.]+/gi, "");
    addUrlVariant(candidates, current, "cdn:stp-limpio", 72, (variant) => {
      variant.searchParams.set("stp", cleanStp);
    });

    addUrlVariant(candidates, current, "cdn:sin-stp", 69, (variant) => {
      variant.searchParams.delete("stp");
    });
  } catch {
    // Ignore malformed variants.
  }
}

function addLinkedInQualityCandidates(candidates, current) {
  ["shrink_2048_2048", "shrink_1200_1200", "shrink_800_800"].forEach((size, index) => {
    addUrlVariant(candidates, current, `linkedin:${size}`, 65 - index, (url) => {
      url.pathname = url.pathname.replace(/shrink_\d+_\d+/gi, size);
    });
  });
}

function addTumblrQualityCandidates(candidates, current) {
  ["2048", "1280"].forEach((size, index) => {
    addUrlVariant(candidates, current, `tumblr:${size}`, 60 - index, (url) => {
      url.pathname = url.pathname.replace(/_(\d{2,4})(\.(?:jpe?g|png|gif|webp))$/i, `_${size}$2`);
    });
  });
}

function addOnlyFansQualityCandidates(candidates, current) {
  if (isOnlyFansFullMediaUrl(current)) {
    addQualityCandidate(candidates, current, "onlyfans-firmada", 90);
    return;
  }

  if (!isOnlyFansThumbnailUrl(current)) return;

  ["c1440", "c960", "c768", "c640", "c512", "c320"].forEach((size, index) => {
    addUrlVariant(candidates, current, `onlyfans-thumb:${size}`, 55 - index, (url) => {
      url.pathname = url.pathname.replace(/\/thumbs\/c\d+\//i, `/thumbs/${size}/`);
      url.pathname = url.pathname.replace(/\/c\d+\//i, `/${size}/`);
    });
  });
}

function addGenericQueryCandidates(candidates, current) {
  addUrlVariant(candidates, current, "query:sin-miniatura", 45, (url) => {
    SIZE_QUERY_PARAMS.forEach((param) => url.searchParams.delete(param));
  });

  addUrlVariant(candidates, current, "query:2048", 40, (url) => {
    ["w", "width"].forEach((param) => {
      if (url.searchParams.has(param)) url.searchParams.set(param, "2048");
    });
    ["h", "height"].forEach((param) => {
      if (url.searchParams.has(param)) url.searchParams.set(param, "2048");
    });
  });
}

function qualityCandidatesForItem(item) {
  const current = normalizeUrl(item?.url || "");
  // La firma de Meta cubre el tamaño: cualquier variante inventada responde 403.
  if (!current || isSignedMetaMediaUrl(current)) return [];

  const candidates = [];
  addQualityCandidate(candidates, current, "actual", 10);
  addQualityCandidate(candidates, upgradeMediaUrl(current), "atajo-hd", 50);

  try {
    const url = new URL(current);
    if (hostMatches(url.hostname, "twimg.com")) addTwitterQualityCandidates(candidates, current);
    if (hostMatches(url.hostname, "pinimg.com")) addPinterestQualityCandidates(candidates, current);
    if (hostMatches(url.hostname, "cdninstagram.com") || hostMatches(url.hostname, "fbcdn.net")) {
      addInstagramQualityCandidates(candidates, current);
    }
    if (hostMatches(url.hostname, "licdn.com")) addLinkedInQualityCandidates(candidates, current);
    if (hostMatches(url.hostname, "media.tumblr.com")) addTumblrQualityCandidates(candidates, current);
    if (isOnlyFansMediaHost(url.hostname)) addOnlyFansQualityCandidates(candidates, current);
    if (isKnownMediaHost(url.hostname)) addGenericQueryCandidates(candidates, current);
  } catch {
    // Keep the current URL candidate only.
  }

  return uniqueQualityCandidates(candidates).slice(0, 14);
}

function tryParseJson(value) {
  const attempts = [value, normalizeEscapes(value)];
  for (const candidate of attempts) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Try next normalized form.
    }
  }
  return null;
}

function isDirectJsonText(value) {
  return /^\s*[\[{][\s\S]*[\]}]\s*$/.test(value);
}

function extractJsonFromHtml(value) {
  const rawText = String(value || "").trim();
  if (isDirectJsonText(rawText)) {
    try {
      return [JSON.parse(rawText)];
    } catch {
      // Puede ser JSON escapado: sigue con las formas normalizadas.
    }
  }
  const normalized = normalizeEscapes(value);
  const documents = [];
  const seenDocuments = new Set();

  function addDocument(text) {
    const trimmed = String(text || "").trim();
    if (!trimmed) return;
    const signature = `${trimmed.length}:${trimmed.slice(0, 120)}`;
    if (seenDocuments.has(signature)) return;
    seenDocuments.add(signature);
    documents.push(trimmed);
  }

  function addScriptDocuments(source) {
    for (const match of String(source || "").matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      const text = match[1].trim();
      if (text.startsWith("{") || text.startsWith("[")) addDocument(text);
      const additionalData = text.match(/__additionalDataLoaded\([^,]+,\s*(\{[\s\S]*\})\);?/);
      if (additionalData) addDocument(additionalData[1]);
    }
  }

  if (isDirectJsonText(rawText)) addDocument(rawText);
  if (normalized !== rawText && isDirectJsonText(normalized)) addDocument(normalized);

  try {
    const doc = new DOMParser().parseFromString(normalized, "text/html");
    doc.querySelectorAll("script").forEach((script) => {
      const text = script.textContent.trim();
      if (text.startsWith("{") || text.startsWith("[")) addDocument(text);
      const additionalData = text.match(/__additionalDataLoaded\([^,]+,\s*(\{[\s\S]*\})\);?/);
      if (additionalData) addDocument(additionalData[1]);
    });
  } catch {
    // Source was not HTML.
  }

  addScriptDocuments(value);
  addScriptDocuments(normalized);
  return documents.map(tryParseJson).filter(Boolean);
}

function isNestedDocumentCandidate(value) {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (text.length < 80 || text.length > 45_000_000) return false;
  return /^(?:[\[{])|<script|__additionalDataLoaded|carousel_media|edge_sidecar_to_children|xdt_api__v1__media__shortcode__web_info/i.test(
    text,
  );
}

function extractNestedJsonDocuments(roots) {
  const documents = [];
  const seenObjects = new WeakSet();
  const seenStrings = new Set();
  const preferredDocumentKeys = new Set(["body", "html", "pageHtml", "source", "sourceHtml"]);

  function rememberDocuments(value) {
    if (!isNestedDocumentCandidate(value)) return;
    const signature = `${value.length}:${value.slice(0, 240)}`;
    if (seenStrings.has(signature)) return;
    seenStrings.add(signature);
    documents.push(...extractJsonFromHtml(value));
  }

  function walk(node, depth = 0) {
    if (!node || typeof node !== "object" || seenObjects.has(node) || depth > 4) return;
    seenObjects.add(node);

    Object.entries(node).forEach(([key, value]) => {
      if (typeof value === "string") {
        if (preferredDocumentKeys.has(key) || /html|body|source/i.test(key)) rememberDocuments(value);
        return;
      }

      if (value && typeof value === "object") walk(value, depth + 1);
    });
  }

  roots.forEach((root) => walk(root));
  return documents;
}

function instagramShortcodeFromUrl(value) {
  try {
    const url = new URL(value);
    if (!hostMatches(url.hostname, "instagram.com")) return "";
    const match = url.pathname.match(/\/(?:[^/]+\/)?(?:p|reels?|tv)\/(?!audio\/)([A-Za-z0-9_-]+)/i);
    return match?.[1] || "";
  } catch {
    return "";
  }
}

function isInstagramProfileCapture(roots) {
  return roots.some((root) => {
    try {
      const url = new URL(root?.url || root?.href || root?.canonicalUrl || "");
      if (!hostMatches(url.hostname, "instagram.com")) return false;
      return /^\/[A-Za-z0-9._]+\/?$/.test(url.pathname);
    } catch {
      return false;
    }
  });
}

function activeInstagramShortcode(roots) {
  for (const root of roots) {
    const shortcode = instagramShortcodeFromUrl(root?.url || root?.href || root?.canonicalUrl || "");
    if (shortcode) return shortcode;
  }
  return "";
}

function filterStructuredMediaForActivePost(items, shortcode) {
  if (!shortcode) return items;
  return items.filter((item) => item.shortcode === shortcode);
}

function bestResource(resources, mediaType = "") {
  if (!Array.isArray(resources) || resources.length === 0) return null;
  return resources
    .filter((item) => item && (item.src || item.url))
    .map((item) => ({
      url: normalizeUrl(item.src || item.url),
      width: Number(item.config_width || item.width || 0),
      height: Number(item.config_height || item.height || 0),
      bitrate: Number(item.bitrate || 0),
      contentType: item.content_type || item.mime_type || "",
    }))
    .filter((item) => item.url && isLikelyMediaUrl(item.url))
    .filter((item) => !mediaType || inferMediaType(item.url) === mediaType)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

function previewResourceScore(item) {
  const width = Number(item?.width || 0);
  const height = Number(item?.height || 0);
  const maxDimension = Math.max(width, height);
  const pixels = width * height;
  if (!maxDimension) return 0;
  if (maxDimension <= PREVIEW_MAX_DIMENSION && maxDimension >= 480) {
    return 3_000_000 - Math.abs(PREVIEW_MAX_DIMENSION - maxDimension) + pixels / 1_000_000;
  }
  if (maxDimension < 480) return 2_000_000 + maxDimension + pixels / 1_000_000;
  return 1_000_000 - (maxDimension - PREVIEW_MAX_DIMENSION) + pixels / 1_000_000;
}

function bestPreviewResource(resources, mediaType = "") {
  if (!Array.isArray(resources) || resources.length === 0) return null;
  return resources
    .filter((item) => item && (item.src || item.url))
    .map((item) => ({
      url: normalizeUrl(item.src || item.url),
      width: Number(item.config_width || item.width || 0),
      height: Number(item.config_height || item.height || 0),
      bitrate: Number(item.bitrate || 0),
      contentType: item.content_type || item.mime_type || "",
    }))
    .filter((item) => item.url && isLikelyMediaUrl(item.url))
    .filter((item) => !mediaType || inferMediaType(item.url) === mediaType)
    .sort((a, b) => previewResourceScore(b) - previewResourceScore(a) || a.width * a.height - b.width * b.height)[0];
}

function bestVideoVariant(resources) {
  if (!Array.isArray(resources) || resources.length === 0) return null;
  return resources
    .filter((item) => item && (item.url || item.src))
    .map((item) => ({
      url: normalizeUrl(item.url || item.src),
      width: Number(item.width || item.config_width || 0),
      height: Number(item.height || item.config_height || 0),
      bitrate: Number(item.bitrate || 0),
      contentType: item.content_type || item.mime_type || "",
    }))
    .filter((item) => item.url && inferMediaType(item.url) === "video")
    .sort((a, b) => b.bitrate - a.bitrate || b.width * b.height - a.width * a.height)[0];
}

function textCaption(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.accessibility_caption === "string") return node.accessibility_caption;
  if (typeof node.caption === "string") return node.caption;
  if (node.caption && typeof node.caption.text === "string") return node.caption.text;
  const captionEdge = node.edge_media_to_caption?.edges?.[0]?.node?.text;
  return typeof captionEdge === "string" ? captionEdge : "";
}

function resourcesFromFields(node, names) {
  return names
    .map((name) => node?.[name])
    .flatMap((value) => {
      if (!value) return [];
      if (typeof value === "string") return [{ src: value }];
      if (typeof value === "object" && typeof value.url === "string") return [value];
      return [];
    });
}

function resourcesFromSrcset(value) {
  return parseSrcset(value);
}

function collectStructuredMedia(root) {
  const items = [];
  const seenObjects = new WeakSet();
  const variantContainerKeys = new Set([
    "display_resources",
    "image_versions2",
    "images",
    "thumbnails",
    "variants",
    "video_info",
    "video_versions",
  ]);

  function addFromNode(node, context = {}) {
    if (!node || typeof node !== "object") return;
    if (seenObjects.has(node)) return;
    seenObjects.add(node);

    const sidecarEdges = node.edge_sidecar_to_children?.edges;
    const sidecarNodes = Array.isArray(sidecarEdges)
      ? sidecarEdges.map((edge) => edge?.node).filter(Boolean)
      : [];
    const carouselNodes = Array.isArray(node.carousel_media) ? node.carousel_media : [];
    const children = sidecarNodes.length > 0 ? sidecarNodes : carouselNodes;

    if (children.length > 0) {
      children.forEach((child, index) =>
        addFromNode(child, {
          ...context,
          parentShortcode: node.shortcode || node.code || context.parentShortcode,
          carouselIndex: index + 1,
          carouselTotal: children.length,
        }),
      );
      return;
    }

    const imageResource =
      bestResource(node.display_resources, "image") ||
      bestResource(node.image_versions2?.candidates, "image") ||
      bestResource(node.images, "image") ||
      bestResource(node.thumbnails, "image") ||
      bestResource(node.square_crop_url ? [{ src: node.square_crop_url }] : [], "image") ||
      bestResource(node.thumbnail_url ? [{ src: node.thumbnail_url }] : [], "image") ||
      bestResource(node.display_url ? [{ src: node.display_url, ...node.dimensions }] : [], "image") ||
      bestResource(node.media_url ? [{ src: node.media_url }] : [], "image") ||
      bestResource(resourcesFromFields(node, [
        "fullImageUrl",
        "image",
        "imageUrl",
        "image_url",
        "media_url_https",
        "og:image",
        "preview_image_url",
        "secure_url",
        "thumbnailUrl",
        "thumbnail_url",
      ]), "image") ||
      bestResource(resourcesFromSrcset(node.srcset || node.srcSet), "image");
    const previewResource =
      bestPreviewResource(node.display_resources, "image") ||
      bestPreviewResource(node.image_versions2?.candidates, "image") ||
      bestPreviewResource(node.images, "image") ||
      bestPreviewResource(node.thumbnails, "image") ||
      bestPreviewResource(node.square_crop_url ? [{ src: node.square_crop_url }] : [], "image") ||
      bestPreviewResource(node.thumbnail_url ? [{ src: node.thumbnail_url }] : [], "image") ||
      bestPreviewResource(node.display_url ? [{ src: node.display_url, ...node.dimensions }] : [], "image") ||
      bestPreviewResource(node.media_url ? [{ src: node.media_url }] : [], "image") ||
      bestPreviewResource(resourcesFromFields(node, [
        "fullImageUrl",
        "image",
        "imageUrl",
        "image_url",
        "media_url_https",
        "og:image",
        "preview_image_url",
        "secure_url",
        "thumbnailUrl",
        "thumbnail_url",
      ]), "image") ||
      bestPreviewResource(resourcesFromSrcset(node.srcset || node.srcSet), "image");
    const videoResource =
      bestVideoVariant(node.video_info?.variants) ||
      bestVideoVariant(node.variants) ||
      bestVideoVariant(node.video_versions) ||
      bestResource(node.video_versions, "video") ||
      bestResource(node.video_url ? [{ url: node.video_url }] : [], "video") ||
      bestResource(resourcesFromFields(node, [
        "contentUrl",
        "content_url",
        "downloadUrl",
        "download_url",
        "mediaUrl",
        "media_url",
        "playbackUrl",
        "playback_url",
        "source",
        "src",
        "streamUrl",
        "stream_url",
        "url",
        "videoUrl",
        "video_url",
      ]), "video");

    if (imageResource || videoResource) {
      const isVideo = Boolean(node.is_video || node.video_url || node.video_versions);
      const hasPlayableVideo = Boolean(isVideo && videoResource);
      const resource = hasPlayableVideo ? videoResource : imageResource || videoResource;
      const thumb = previewResource?.url || imageResource?.url || resource.url;
      const mediaUrl = canonicalMediaUrl(resource.url) || resource.url;
      const dimensions = dimensionsFromUrl(mediaUrl);
      items.push({
        url: mediaUrl,
        previewUrl: displayPreviewUrl(thumb),
        coverUrl: hasPlayableVideo && imageResource?.url ? canonicalMediaUrl(imageResource.url) || imageResource.url : "",
        coverWidth: hasPlayableVideo ? Number(imageResource?.width || 0) : 0,
        coverHeight: hasPlayableVideo ? Number(imageResource?.height || 0) : 0,
        type: hasPlayableVideo ? "video" : inferMediaType(mediaUrl),
        width: resource.width || node.dimensions?.width || node.original_width || dimensions.width || 0,
        height: resource.height || node.dimensions?.height || node.original_height || dimensions.height || 0,
        shortcode: node.shortcode || node.code || context.parentShortcode || "",
        carouselIndex: context.carouselIndex || 0,
        carouselTotal: context.carouselTotal || 0,
        caption: textCaption(node),
        platform: platformFromUrl(resource.url),
        source: context.carouselIndex ? `carousel ${context.carouselIndex}` : "structured",
        category: context.category || "",
      });
    }

    Object.entries(node).forEach(([key, value]) => {
      if (variantContainerKeys.has(key)) return;
      if (value && typeof value === "object") addFromNode(value, context);
    });
  }

  addFromNode(root);
  return items;
}

function extractUrlCandidates(value) {
  const normalized = normalizeEscapes(value);
  const urls = new Set();
  const urlPattern = /https?:\/\/[^\s"'<>\\)]+/g;
  for (const match of normalized.matchAll(urlPattern)) {
    const url = canonicalMediaUrl(match[0]);
    if (isLikelyMediaUrl(url)) urls.add(url);
  }
  return [...urls].map((url) => ({
    url,
    previewUrl: displayPreviewUrl(url),
    type: inferMediaType(url),
    ...dimensionsFromUrl(url),
    shortcode: "",
    caption: "",
    source: "regex",
  }));
}

const isLikelyMediaUrl = memoizeByUrl((value) => {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    const pathAndQuery = `${url.pathname}${url.search}`;
    const mediaParamNames = ["format", "name", "stp", "ccb", "efg", "oh", "oe", "_nc_ht", "mime_type", "content_type", "video_id", "ig_cache_key"];
    const hasMediaParamName = mediaParamNames.some((param) => url.searchParams.has(param));
    const hasMediaParamValue = [...url.searchParams.entries()].some(([key, paramValue]) =>
      /(?:image|img|photo|video|jpeg|jpg|png|webp|gif|mp4|m3u8)/i.test(`${key}=${paramValue}`),
    );
    const hasMediaPathSignal = /(?:^|[/?&._-])(?:image|img|photo|media|video|playback|reel|story|thumbnail|thumb)(?:[/?&._=-]|$)/i.test(pathAndQuery);
    if (hostMatches(url.hostname, "twimg.com")) {
      return isTwitterGalleryMediaUrl(url.toString());
    }
    if (isOnlyFansMediaHost(url.hostname)) {
      return MEDIA_EXTENSIONS.test(pathAndQuery) && !/\/api(?:\/|$)/i.test(url.pathname);
    }
    return (
      MEDIA_EXTENSIONS.test(pathAndQuery) ||
      (isKnownMediaHost(url.hostname) && !/\.(js|css|json|woff2?|map)(?:$|[?#])/i.test(pathAndQuery)) ||
      hasMediaParamName ||
      hasMediaParamValue ||
      hasMediaPathSignal
    );
  } catch {
    return false;
  }
});

function isStaticAssetUrl(value) {
  try {
    const url = new URL(value);
    return /\.(?:js|css|json|woff2?|ttf|otf|map|wasm)(?:$|[?#])/i.test(`${url.pathname}${url.search}`);
  } catch {
    return true;
  }
}

function isBrowserMediaInitiator(value) {
  return /^(?:img|image|video|media|source)$/i.test(String(value || ""));
}

function mediaItemFromPerformanceResource(value) {
  const rawUrl = normalizeUrl(value?.url || value?.name || "");
  if (!rawUrl || isStaticAssetUrl(rawUrl)) return null;

  const hasMediaInitiator = isBrowserMediaInitiator(value?.initiatorType);
  const hasDirectMediaSignal =
    MEDIA_EXTENSIONS.test(rawUrl) || /(?:mime_type|content_type)=(?:image|video)|(?:image|video)\/(?:jpeg|jpg|png|webp|gif|mp4|m3u8)/i.test(rawUrl);
  if (!hasMediaInitiator && !hasDirectMediaSignal) return null;

  const existing = mediaItemFromUrl(rawUrl, "performance-resource");
  if (existing) {
    return {
      ...existing,
      performanceInitiator: value?.initiatorType || "",
      transferSize: Number(value?.transferSize || 0),
      decodedBodySize: Number(value?.decodedBodySize || 0),
    };
  }

  const type = /video|media/i.test(String(value?.initiatorType || "")) || inferMediaType(rawUrl) === "video" ? "video" : "image";
  return {
    url: rawUrl,
    previewUrl: type === "video" ? "" : displayPreviewUrl(rawUrl),
    type,
    width: 0,
    height: 0,
    shortcode: "",
    caption: "",
    platform: platformFromUrl(rawUrl),
    source: "performance-resource",
    performanceInitiator: value?.initiatorType || "",
    transferSize: Number(value?.transferSize || 0),
    decodedBodySize: Number(value?.decodedBodySize || 0),
  };
}

function instagramVideoMetadata(value) {
  return instagramMediaMetadata(value);
}

function instagramAudioTrackMap(items) {
  const tracks = new Map();
  items.forEach((item) => {
    if (item?.type !== "video" || instagramTrackType(item.url) !== "audio") return;
    const key = mediaIdentity(item.url);
    if (key) tracks.set(key, item.url);
  });
  return tracks;
}

function attachInstagramAudioTracks(items, tracks) {
  return items.flatMap((item) => {
    if (item?.type !== "video") return [item];
    if (instagramTrackType(item.url) === "audio") return [];
    const tag = String(instagramVideoMetadata(item.url)?.vencode_tag || "");
    const audioUrl = /xpvds/i.test(tag) ? tracks.get(mediaIdentity(item.url)) || "" : "";
    return [{ ...item, audioUrl: audioUrl || item.audioUrl || "" }];
  });
}

function filterInstagramAudioTrackItems(items) {
  return items.filter((item) => item?.type !== "video" || instagramTrackType(item.url) !== "audio");
}

function isInstagramBackgroundVideoResource(value) {
  try {
    const url = new URL(value);
    const metadata = instagramVideoMetadata(value);
    const delegatedHost = url.searchParams.get("_nc_ht") || "";
    const isInstagramCdn =
      hostMatches(url.hostname, "fbcdn.net") &&
      (delegatedHost.includes("instagram") || metadata?.client_name === "ig");
    if (!isInstagramCdn || inferMediaType(value) !== "video") return false;

    return (
      url.hostname.startsWith("video.") &&
      (metadata?.video_id === null || /(?:xpvds|dash)/i.test(String(metadata?.vencode_tag || "")))
    );
  } catch {
    return false;
  }
}

function addCanonicalMediaUrl(target, value) {
  const url = canonicalMediaUrl(value);
  if (url && isLikelyMediaUrl(url)) target.add(url);
}

function collectCaptureUrlContext(jsonRoots) {
  const context = {
    resources: new Set(),
    elements: new Set(),
    visible: new Set(),
    hiddenMedia: new Set(),
    hasCapture: false,
  };
  const seenObjects = new WeakSet();

  function isVisibleCapturedMedia(value) {
    const clientWidth = Number(value?.clientWidth || 0);
    const clientHeight = Number(value?.clientHeight || 0);
    const width = Number(value?.width || 0);
    const height = Number(value?.height || 0);
    return (
      (clientWidth >= 64 && clientHeight >= 64) ||
      (clientWidth === 0 && clientHeight === 0 && value?.tag === "img" && width >= 300 && height >= 300)
    );
  }

  function addArrayUrls(target, values) {
    if (!Array.isArray(values)) return;
    values.forEach((value) => {
      if (typeof value === "string") {
        addCanonicalMediaUrl(target, value);
        return;
      }

      if (value && typeof value === "object") {
        [
          value.url,
          value.name,
          value.currentSrc,
          value.src,
          value.poster,
          value.href,
          value.content,
        ].forEach((candidate) => addCanonicalMediaUrl(target, candidate));
      }
    });
  }

  function walk(node) {
    if (!node || typeof node !== "object" || seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node.resources)) {
      context.hasCapture = true;
      addArrayUrls(context.resources, node.resources);
    }

    if (Array.isArray(node.performanceResources)) {
      context.hasCapture = true;
      addArrayUrls(context.resources, node.performanceResources);
    }

    if (Array.isArray(node.elements)) {
      context.hasCapture = true;
      addArrayUrls(context.elements, node.elements);
    }

    if (Array.isArray(node.mediaElements)) {
      context.hasCapture = true;
      node.mediaElements.forEach((value) => {
        const target = isVisibleCapturedMedia(value) ? context.visible : context.hiddenMedia;
        addArrayUrls(target, [value]);
      });
    }

    Object.values(node).forEach((value) => {
      if (value && typeof value === "object") walk(value);
    });
  }

  jsonRoots.forEach(walk);
  context.resourceOnly = new Set(
    [...context.resources].filter((url) => !context.elements.has(url) && !context.visible.has(url)),
  );
  return context;
}

function filterCaptureResourceNoise(items, rows, captureContext) {
  if (!captureContext.hasCapture || (captureContext.resourceOnly.size === 0 && captureContext.hiddenMedia.size === 0)) {
    return items;
  }

  return items.filter((item, index) => {
    const key = canonicalMediaUrl(item.url) || item.url;
    const resourceOnly = captureContext.resourceOnly.has(key);
    const hiddenCaptureMedia = captureContext.hiddenMedia.has(key) && !captureContext.visible.has(key);
    const visiblyRendered = captureContext.visible.has(key);
    const domMention = captureContext.elements.has(key);
    const sourceAllowsFiltering =
      item.source === "regex" ||
      item.source === "resource" ||
      (item.source === "capture-element" && hiddenCaptureMedia);
    const shouldFilter =
      ((resourceOnly && !domMention && !visiblyRendered) || (hiddenCaptureMedia && !visiblyRendered)) &&
      sourceAllowsFiltering &&
      item.type === "video" &&
      isInstagramBackgroundVideoResource(item.url);

    if (!shouldFilter) return true;

    rows.push(
      reportRowForItem(
        item,
        "filtrada",
        "video fbcdn de performance sin elemento visible",
        rows.length || index,
      ),
    );
    return false;
  });
}

const DUPLICATE_METADATA = ["caption", "shortcode", "carouselIndex", "carouselTotal", "category", "coverUrl", "coverWidth", "coverHeight", "hd"];

function bestPreviewUrl(...values) {
  const score = (value) => {
    const { width, height } = dimensionsFromUrl(value);
    return Math.max(width, height) >= 320 ? previewResourceScore({ width, height }) : 0;
  };
  return values.filter(imagePreviewUrl).reduce((best, value) => (best && score(best) >= score(value) ? best : value), "");
}

// "p1080x1080" y "s1080x1080" son cajas, no medidas: la proporción real sale de la otra variante.
function boxedDimensions(preferred, other) {
  const box = dimensionsFromUrl(preferred.url);
  const isBox = box.width > 0 && box.width === box.height && preferred.width === box.width && preferred.height === box.height;
  if (!isBox || !other.width || !other.height || other.width === other.height) return {};
  const side = /[/_]s\d+x\d+/i.test(preferred.url) ? Math.max(other.width, other.height) : Math.min(other.width, other.height);
  const scale = box.width / side;
  return { width: Math.round(other.width * scale), height: Math.round(other.height * scale) };
}

function mergeDuplicateItems(previous, item) {
  const preferred = preferMediaItem(previous, item);
  const other = preferred === previous ? item : previous;
  const merged = {
    ...other,
    ...preferred,
    ...boxedDimensions(preferred, other),
    previewUrl: bestPreviewUrl(preferred.previewUrl, other.previewUrl),
  };
  DUPLICATE_METADATA.forEach((field) => {
    merged[field] = preferred[field] || other[field] || merged[field];
  });
  return merged;
}

function dedupeItems(items) {
  const byKey = new Map();
  items.forEach((item) => {
    const key = mediaIdentity(canonicalMediaUrl(item.url) || item.url);
    const previous = byKey.get(key);
    if (!previous) return void byKey.set(key, item);
    byKey.set(key, mergeDuplicateItems(previous, item));
  });
  return [...byKey.values()];
}

function dedupeItemsWithReport(items, rows) {
  const indexes = new Map();
  const result = [];

  items.forEach((item, index) => {
    const key = mediaIdentity(canonicalMediaUrl(item.url) || item.url);
    if (indexes.has(key)) {
      rows.push(reportRowForItem(item, "filtrada", "duplicada", index));
      const resultIndex = indexes.get(key);
      result[resultIndex] = mergeDuplicateItems(result[resultIndex], item);
      return;
    }

    indexes.set(key, result.length);
    result.push(item);
  });

  return result;
}

function mediaQualityRank(item) {
  const dimensions = dimensionsFromUrl(item.url);
  const pixels = (item.width || dimensions.width || 0) * (item.height || dimensions.height || 0);
  let score = pixels;

  if (isOnlyFansFullMediaUrl(item.url)) score += 10_000_000_000;
  if (isOnlyFansThumbnailUrl(item.url)) score -= 10_000_000_000;
  if (/\/(?:avatar|header)\.(?:jpe?g|png|webp)(?:$|[?#])/i.test(item.url)) score -= 2_000_000_000;
  if (/\/thumbs\//i.test(item.url)) score -= 1_000_000_000;
  if (item.source === "structured") score += 500_000;
  if (item.source === "img" || item.source === "srcset") score += 250_000;
  if (item.source && item.source.includes("screenshot")) score += 180_000; // keep visible grid tiles from screenshots more visible

  return score;
}

function filterLowQualityOnlyFansItems(items) {
  const hasFullOnlyFansMedia = items.some((item) => isOnlyFansFullMediaUrl(item.url));
  if (!hasFullOnlyFansMedia) return items;
  return items.filter((item) => !isOnlyFansThumbnailUrl(item.url));
}

// Un video resuelto por la extensión nunca es miniatura, aunque mida poco o no se pueda medir.
function isResolvedVideo(item) {
  return item.type === "video" && String(item.source || "").startsWith("structured");
}

function hasKnownSmallDimension(item) {
  if (isResolvedVideo(item)) return false;
  if (item.type === "image" && isTwitterOriginalGalleryMediaUrl(item.url)) return false;

  const { width, height } = itemDimensions(item);
  if (width > 0 && width <= 540) return true;
  if (height > 0 && height <= 540) return true;

  const urlDimensions = dimensionsFromUrl(item.url);
  if (urlDimensions.width > 0 && urlDimensions.width <= 540) return true;
  if (urlDimensions.height > 0 && urlDimensions.height <= 540) return true;

  return item.type === "image" && width === 0 && height === 0 && isLikelySmallThumbnailUrl(item.url);
}

function filterSmallKnownItems(items) {
  return items.filter((item) => !hasKnownSmallDimension(item));
}

function smallKnownReason(item) {
  if (isResolvedVideo(item)) return "";
  if (item.type === "image" && isTwitterOriginalGalleryMediaUrl(item.url)) return "";

  const { width, height } = itemDimensions(item);
  const urlDimensions = dimensionsFromUrl(item.url);
  const parts = [];

  if (width > 0 && width <= 540) parts.push(`ancho ${width}`);
  if (height > 0 && height <= 540) parts.push(`alto ${height}`);
  if (urlDimensions.width > 0 && urlDimensions.width <= 540) parts.push(`url ancho ${urlDimensions.width}`);
  if (urlDimensions.height > 0 && urlDimensions.height <= 540) parts.push(`url alto ${urlDimensions.height}`);
  if (parts.length === 0 && isLikelySmallThumbnailUrl(item.url)) parts.push("thumbnail por URL");
  return parts.length > 0 ? `dimension <=540 (${parts.join(", ")})` : "";
}

function isPreviewProbeFailure(result) {
  return ["hls-skip", "image-load-error", "timeout", "video-metadata-error"].includes(result?.error || "");
}

function filterItemsWithReport(items, rows) {
  const hasFullOnlyFansMedia = items.some((item) => isOnlyFansFullMediaUrl(item.url));
  const accepted = [];

  items.forEach((item, index) => {
    if (hasFullOnlyFansMedia && isOnlyFansThumbnailUrl(item.url)) {
      rows.push(reportRowForItem(item, "filtrada", "thumbnail onlyfans", index));
      return;
    }

    const smallReason = smallKnownReason(item);
    if (smallReason) {
      rows.push(reportRowForItem(item, "filtrada", smallReason, index));
      return;
    }

    accepted.push(item);
    rows.push(reportRowForItem(item, "aceptada", "pasa filtros iniciales", index));
  });

  return accepted;
}

function carouselIndexForItem(item) {
  return Number(item?.carouselIndex || 0);
}

function carouselGroupKey(item) {
  const index = carouselIndexForItem(item);
  const shortcode = String(item?.shortcode || "");
  return shortcode && index > 0 ? shortcode : "";
}

function carouselTotalForItem(item, items = currentItems) {
  const explicitTotal = Number(item?.carouselTotal || 0);
  if (explicitTotal > 0) return explicitTotal;

  const key = carouselGroupKey(item);
  if (!key) return 0;
  return items.filter((candidate) => carouselGroupKey(candidate) === key).length;
}

function carouselPositionLabel(item, items = currentItems) {
  const index = carouselIndexForItem(item);
  if (!carouselGroupKey(item) || index <= 0) return "";
  const total = carouselTotalForItem(item, items);
  return `${index}/${total || "?"}`;
}

function sortMediaItems(items) {
  const carouselGroups = new Map();
  items.forEach((item, originalIndex) => {
    const key = carouselGroupKey(item);
    if (!key) return;

    const previous = carouselGroups.get(key);
    const rank = mediaQualityRank(item);
    if (!previous) {
      carouselGroups.set(key, { firstIndex: originalIndex, rank });
      return;
    }

    previous.rank = Math.max(previous.rank, rank);
    previous.firstIndex = Math.min(previous.firstIndex, originalIndex);
  });

  return [...items]
    .map((item, originalIndex) => ({ item, originalIndex }))
    .sort((a, b) => {
      const aCarouselKey = carouselGroupKey(a.item);
      const bCarouselKey = carouselGroupKey(b.item);
      if (aCarouselKey && aCarouselKey === bCarouselKey) {
        return carouselIndexForItem(a.item) - carouselIndexForItem(b.item) || a.originalIndex - b.originalIndex;
      }

      const aGroup = carouselGroups.get(aCarouselKey);
      const bGroup = carouselGroups.get(bCarouselKey);
      const aRank = aGroup?.rank ?? mediaQualityRank(a.item);
      const bRank = bGroup?.rank ?? mediaQualityRank(b.item);
      if (aRank !== bRank) return bRank - aRank;

      if (aGroup && bGroup) return aGroup.firstIndex - bGroup.firstIndex;
      if (aGroup || bGroup) return (aGroup?.firstIndex ?? a.originalIndex) - (bGroup?.firstIndex ?? b.originalIndex);
      return a.originalIndex - b.originalIndex;
    })
    .map(({ item }) => item);
}

function mediaItemFromUrl(url, source, extra = {}) {
  if (!url) return null;
  const upgraded = canonicalMediaUrl(url);
  if (!upgraded || !isLikelyMediaUrl(upgraded)) return null;
  const dimensions = dimensionsFromUrl(upgraded);
  const previewUrl = extra.previewUrl ? displayPreviewUrl(extra.previewUrl) : displayPreviewUrl(upgraded);
  return {
    url: upgraded,
    previewUrl,
    coverUrl: imagePreviewUrl(extra.coverUrl) ? canonicalMediaUrl(extra.coverUrl) || extra.coverUrl : "",
    coverWidth: Number(extra.coverWidth || 0),
    coverHeight: Number(extra.coverHeight || 0),
    hd: /^https:/i.test(extra.hd?.url || "") ? extra.hd : null,
    type: inferMediaType(upgraded),
    width: Number(extra.width || dimensions.width || 0),
    height: Number(extra.height || dimensions.height || 0),
    shortcode: extra.shortcode || "",
    carouselIndex: Number(extra.carouselIndex || 0),
    carouselTotal: Number(extra.carouselTotal || 0),
    caption: extra.caption || "",
    platform: extra.platform || platformFromUrl(upgraded),
    category: extra.category || "",
    source,
  };
}

function platformFromUrl(value) {
  try {
    const host = new URL(value).hostname.replace(/^www\./, "");
    if (host.includes("instagram") || host.includes("cdninstagram") || host.includes("fbcdn")) return "instagram";
    if (host.includes("twimg") || host === "x.com" || host === "twitter.com") return "x";
    if (host.includes("tiktok") || host.includes("muscdn")) return "tiktok";
    if (host.includes("reddit") || host === "redd.it") return "reddit";
    if (host.includes("pinimg") || host.includes("pinterest")) return "pinterest";
    if (host.includes("licdn")) return "linkedin";
    if (host.includes("onlyfans")) return "onlyfans";
    return host.split(".").slice(-2, -1)[0] || "media";
  } catch {
    return "media";
  }
}

function inferCategory(item, captureUrl = "") {
  if (item.category && typeof item.category === "string" && item.category.length > 1) {
    return item.category;
  }
  const capture = captureUrl || "";
  const url = (item.url || "") + " " + capture;
  const src = (item.source || "").toLowerCase();
  const short = item.shortcode || "";

  if (/screenshot/.test(src)) return "Screenshot";
  if (item.carouselIndex > 0 || /carrusel|carousel/.test(src)) return "Carrusel";
  if (/\/stories\/highlights\/|highlight|destacad/i.test(url + src)) return "Highlights";
  if (/\/reel\//i.test(capture) || /\/reel\//i.test(item.postUrl || "") || /reel/i.test(src)) return "Reels";
  if (/\/stories\//i.test(capture) && !/highlight/i.test(capture)) return "Stories";
  if (/\/tagged\//i.test(capture)) return "Etiquetados";
  if (/\/p\//i.test(capture) || /\/p\//i.test(item.postUrl || "")) return "Publicación";
  if (short) return "Publicación";
  if (/^https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9._]+\/?$/i.test(capture)) return "Perfil";
  return "Otro";
}

function extractDomMedia(value) {
  const items = [];
  if (isDirectJsonText(value)) return items;
  const normalized = normalizeEscapes(value);
  if (isDirectJsonText(normalized)) return items;

  try {
    const doc = new DOMParser().parseFromString(normalized, "text/html");
    const metaSelectors = [
      "meta[property='og:image']",
      "meta[property='og:image:secure_url']",
      "meta[property='og:video']",
      "meta[property='og:video:url']",
      "meta[property='og:video:secure_url']",
      "meta[name='twitter:image']",
      "meta[name='twitter:player:stream']",
    ];

    doc.querySelectorAll(metaSelectors.join(",")).forEach((meta) => {
      const url = meta.getAttribute("content");
      const item = mediaItemFromUrl(url, "meta");
      if (item) items.push(item);
    });

    doc.querySelectorAll("img[src], video[src], source[src], a[href]").forEach((node) => {
      const url = node.getAttribute("src") || node.getAttribute("href");
      const item = mediaItemFromUrl(url, node.tagName.toLowerCase());
      if (item) items.push(item);
    });

    doc.querySelectorAll("[style]").forEach((node) => {
      const style = node.getAttribute("style") || "";
      for (const match of style.matchAll(/url\((['"]?)(https?:\/\/.+?)\1\)/g)) {
        const item = mediaItemFromUrl(match[2], "background");
        if (item) items.push(item);
      }
    });

    doc.querySelectorAll("*").forEach((node) => {
      [
        "content",
        "data-full-url",
        "data-href",
        "data-image",
        "data-original",
        "data-src",
        "data-url",
        "data-video-url",
        "poster",
      ].forEach((attr) => {
        const item = mediaItemFromUrl(node.getAttribute(attr), attr);
        if (item) items.push(item);
      });
    });

    doc.querySelectorAll("img[srcset], source[srcset]").forEach((node) => {
      resourcesFromSrcset(node.getAttribute("srcset")).forEach((resource) => {
        const item = mediaItemFromUrl(resource.src, "srcset");
        if (item) items.push(item);
      });
    });
  } catch {
    // Not HTML.
  }

  return items;
}

function collectCapturedMediaElements(root) {
  const items = [];
  const seenObjects = new WeakSet();

  function addMediaElement(value) {
    const url = normalizeUrl(value?.url || value?.currentSrc || value?.src || value?.poster || "");
    if (!url) return;
    const width = Number(value.width || value.naturalWidth || value.videoWidth || 0);
    const height = Number(value.height || value.naturalHeight || value.videoHeight || 0);
    const item = mediaItemFromUrl(url, "capture-element", {
      width,
      height,
      shortcode: value?.shortcode,
      caption: value?.caption,
      category: value?.category,
    });
    if (item) items.push(item);
  }

  function walk(node) {
    if (!node || typeof node !== "object" || seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node.mediaElements)) {
      node.mediaElements.forEach(addMediaElement);
    }

    Object.values(node).forEach((value) => {
      if (value && typeof value === "object") walk(value);
    });
  }

  walk(root);
  return items;
}

function collectCapturedPerformanceResources(root) {
  const items = [];
  const seenObjects = new WeakSet();

  function walk(node) {
    if (!node || typeof node !== "object" || seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node.performanceResources)) {
      node.performanceResources.forEach((value) => {
        const item = mediaItemFromPerformanceResource(value);
        if (item) items.push(item);
      });
    }

    Object.values(node).forEach((value) => {
      if (value && typeof value === "object") walk(value);
    });
  }

  walk(root);
  return items;
}

function collectCapturedStructuredMedia(root) {
  const items = [];
  const seenObjects = new WeakSet();

  function addStructuredMedia(value) {
    const item = mediaItemFromUrl(value?.url, "structured-capture", {
      width: value?.width,
      height: value?.height,
      previewUrl: value?.previewUrl,
      coverUrl: value?.coverUrl,
      coverWidth: value?.coverWidth,
      coverHeight: value?.coverHeight,
      hd: value?.hd,
      shortcode: value?.shortcode,
      carouselIndex: value?.carouselIndex,
      carouselTotal: value?.carouselTotal,
      caption: value?.caption,
      category: value?.category,
      platform: value?.platform,
    });
    if (item) items.push(item);
  }

  function walk(node) {
    if (!node || typeof node !== "object" || seenObjects.has(node)) return;
    seenObjects.add(node);

    if (Array.isArray(node.structuredMedia)) {
      node.structuredMedia.forEach(addStructuredMedia);
    }

    Object.values(node).forEach((value) => {
      if (value && typeof value === "object") walk(value);
    });
  }

  walk(root);
  return items;
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("No se pudo cargar la imagen"));
    };
    img.src = url;
  });
}

async function extractInstagramGridFromScreenshot(file) {
  const img = await loadImageFromFile(file);
  const w = img.width;
  const h = img.height;

  if (w < 200 || h < 200) {
    // Tiny image, just return the whole thing as one item
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    c.getContext("2d").drawImage(img, 0, 0);
    const dataUrl = c.toDataURL("image/jpeg", 0.9);
    return [{
      url: dataUrl,
      previewUrl: dataUrl,
      type: "image",
      width: w,
      height: h,
      shortcode: "",
      caption: "",
      source: "screenshot",
      platform: "instagram",
    }];
  }

  // Heuristic: on full profile screenshots the grid usually starts after ~30-38% from top.
  // We bias towards the lower portion. Also try a slightly lower start for safety.
  const candidates = [0.30, 0.34, 0.38];
  let bestTiles = [];
  let bestScore = -1;

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  for (const startFrac of candidates) {
    const gridStartY = Math.floor(h * startFrac);
    const usableH = h - gridStartY;
    if (usableH < Math.min(180, h * 0.25)) continue;

    // Most common desktop view: 3 columns
    const cols = 3;
    const cellW = Math.floor(w / cols);
    const cellH = cellW; // posts are square

    const rows = Math.max(1, Math.floor(usableH / cellH));
    const tiles = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const sx = c * cellW;
        const sy = gridStartY + r * cellH;
        if (sy + cellH * 0.6 > h) continue; // too close to bottom edge

        canvas.width = cellW;
        canvas.height = cellH;
        ctx.clearRect(0, 0, cellW, cellH);
        ctx.drawImage(img, sx, sy, cellW, cellH, 0, 0, cellW, cellH);

        // Quick "has content" check via small sample variance
        const sampleW = Math.min(28, cellW);
        const sampleH = Math.min(28, cellH);
        const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
        let sum = 0;
        let sumSq = 0;
        const n = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
          const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
          sum += lum;
          sumSq += lum * lum;
        }
        const mean = sum / n;
        const variance = sumSq / n - mean * mean;

        if (variance > 380) {
          const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
          tiles.push({
            url: dataUrl,
            previewUrl: dataUrl,
            type: "image",
            width: cellW,
            height: cellH,
            shortcode: "",
            caption: "",
            source: "screenshot-grid",
            platform: "instagram",
          });
        }
      }
    }

    // Score = number of tiles with some preference for starting lower (more conservative grid)
    const score = tiles.length * 10 - (startFrac * 5);
    if (score > bestScore && tiles.length > 0) {
      bestScore = score;
      bestTiles = tiles;
    }
  }

  // Always include the full screenshot as first item (reference)
  const fullC = document.createElement("canvas");
  fullC.width = w;
  fullC.height = h;
  fullC.getContext("2d").drawImage(img, 0, 0);
  const fullUrl = fullC.toDataURL("image/jpeg", 0.82);

  const fullItem = {
    url: fullUrl,
    previewUrl: fullUrl,
    type: "image",
    width: w,
    height: h,
    shortcode: "",
    caption: "",
    source: "screenshot-full",
    platform: "instagram",
  };

  return bestTiles.length > 0 ? [fullItem, ...bestTiles] : [fullItem];
}

function parseMediaDetailed(raw) {
  const jsonRoots = extractJsonFromHtml(raw);
  const nestedJsonRoots = extractNestedJsonDocuments(jsonRoots);
  const structuredRoots = [...jsonRoots, ...nestedJsonRoots];
  const activeShortcode = activeInstagramShortcode(jsonRoots);
  const isProfileCapture = isInstagramProfileCapture(jsonRoots);
  const captureContext = collectCaptureUrlContext(jsonRoots);
  const captureItems = jsonRoots.flatMap(collectCapturedMediaElements);
  const performanceItems = jsonRoots.flatMap(collectCapturedPerformanceResources);
  const captureStructured = jsonRoots.flatMap(collectCapturedStructuredMedia);
  const structured = filterStructuredMediaForActivePost(
    [...captureStructured, ...structuredRoots.flatMap(collectStructuredMedia)],
    activeShortcode,
  );
  const domItems = extractDomMedia(raw);
  const regexItems = extractUrlCandidates(raw);
  const reportRows = [];
  const structuredVideoCovers = new Set(
    structured
      .filter((item) => item.type === "video" && item.coverUrl)
      .map((item) => mediaIdentity(item.coverUrl)),
  );
  const withoutDetachedVideoCovers = (items) => items.filter((item) =>
    item.type === "video" || !structuredVideoCovers.has(mediaIdentity(item.url)),
  );
  const captureItemsWithoutCovers = withoutDetachedVideoCovers(captureItems);
  const performanceItemsWithoutCovers = withoutDetachedVideoCovers(performanceItems);
  const domItemsWithoutCovers = withoutDetachedVideoCovers(domItems);
  const regexItemsWithoutCovers = withoutDetachedVideoCovers(regexItems);
  const structuredShortcodes = new Set(structured.map((item) => item.shortcode).filter(Boolean));
  const profilePostCovers = captureItemsWithoutCovers.filter(
    (item) => item.shortcode && !structuredShortcodes.has(item.shortcode),
  );
  const completeRawItems = [
    ...structured,
    ...captureItemsWithoutCovers,
    ...performanceItemsWithoutCovers,
    ...domItemsWithoutCovers,
    ...regexItemsWithoutCovers,
  ];
  const audioTracks = instagramAudioTrackMap(completeRawItems);
  const completeCandidateItems = filterInstagramAudioTrackItems(completeRawItems);
  const isStoryCapture = jsonRoots.some((root) => instagramStoryContext(root?.url));
  const candidateRawItems =
    isStoryCapture && captureStructured.length > 0
      ? captureStructured
      : activeShortcode && structured.length > 0
      ? structured
      : isProfileCapture && structured.length > 0
        ? [...structured, ...profilePostCovers]
        : [
            ...structured,
            ...captureItemsWithoutCovers,
            ...performanceItemsWithoutCovers,
            ...domItemsWithoutCovers,
            ...regexItemsWithoutCovers,
          ];
  const candidateItems = filterInstagramAudioTrackItems(candidateRawItems);
  const allItems = sortMediaItems(attachInstagramAudioTracks(dedupeItems(completeCandidateItems), audioTracks));
  // La vista limpia elige qué mostrar; la captura completa dice cuál es la mejor ruta conocida de cada archivo.
  const bestByIdentity = new Map(allItems.map((item) => [mediaIdentity(item.url), item]));
  const deduped = attachInstagramAudioTracks(dedupeItemsWithReport(candidateItems, reportRows), audioTracks).map((item) => {
    const best = bestByIdentity.get(mediaIdentity(item.url));
    return best && best.url !== item.url ? mergeDuplicateItems(item, best) : item;
  });
  const withoutResourceNoise = filterCaptureResourceNoise(deduped, reportRows, captureContext);
  const filtered = filterItemsWithReport(withoutResourceNoise, reportRows);
  const items = sortMediaItems(filtered);
  // enrich with category inference (uses capture context if available in roots)
  const captureUrl = jsonRoots.find((r) => r && (r.url || r.href))?.url || jsonRoots.find((r) => r && r.canonicalUrl)?.canonicalUrl || "";
  items.forEach((it) => {
    if (!it.category) it.category = inferCategory(it, captureUrl);
  });
  lastGalleryReport = reportRows;
  return { items, allItems, reportRows };
}

function parseMedia(raw) {
  return parseMediaDetailed(raw).items;
}

function extractTwitterStatusUrls(raw) {
  const normalized = normalizeEscapes(raw);
  const urls = new Set();
  const pattern = /(?:https?:\/\/(?:x|twitter)\.com)?\/([a-z0-9_]{1,20})\/status\/(\d+)(?:\/(?:photo|video)\/\d+)?/gi;

  for (const match of normalized.matchAll(pattern)) {
    urls.add(`https://x.com/${match[1]}/status/${match[2]}`);
  }

  return [...urls];
}

async function resolvePageMediaItems(raw) {
  // El resolutor de enlaces de X sólo existe en el servidor local.
  if (!isLocalServerMode) return [];

  const statusUrls = extractTwitterStatusUrls(raw).slice(0, 30);
  if (statusUrls.length === 0) return [];

  const batches = await mapWithConcurrency(statusUrls, 3, async (statusUrl) => {
    try {
      const response = await fetch(`/api/resolve-page-media?url=${encodeURIComponent(statusUrl)}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !payload.ok || !Array.isArray(payload.media)) return [];

      return payload.media
        .map((entry) =>
          mediaItemFromUrl(entry.url || entry, "x:status-page", {
            width: entry.width || 0,
            height: entry.height || 0,
            shortcode: entry.statusId || statusUrl.split("/").pop() || "",
          }),
        )
        .filter(Boolean);
    } catch {
      return [];
    }
  });

  return batches.flat();
}

async function resolveAndMergePageMedia(raw, label = "galeria") {
  const resolveId = ++activeResolveId;
  const resolvedItems = await resolvePageMediaItems(raw);
  if (resolveId !== activeResolveId || resolvedItems.length === 0) return;

  resolvedItems.forEach((item, index) => {
    lastGalleryReport.push(reportRowForItem(item, "aceptada", "x status resuelto", lastGalleryReport.length + index));
  });

  const before = cleanGalleryItems.length;
  setCleanGalleryItems(sortMediaItems(dedupeItemsWithReport([...cleanGalleryItems, ...resolvedItems], lastGalleryReport)));
  setCompleteGalleryItems(sortMediaItems(dedupeItems([...completeGalleryItems, ...resolvedItems])));
  const added = Math.max(0, cleanGalleryItems.length - before);
  renderActiveGallery();
  setMessage(
    `Galeria actualizada: ${cleanGalleryItems.length} elemento(s) utiles${added ? `, +${added} por enlaces X` : ""}. Refinando dimensiones en segundo plano...`,
  );
  void runGalleryAudit(cleanGalleryItems, label);
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (!bytes) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function itemDimensions(item) {
  const dimensions = dimensionsFromUrl(item.url);
  return {
    width: Number(item.width || dimensions.width || 0),
    height: Number(item.height || dimensions.height || 0),
  };
}

function reportRowForItem(item, status, reason, index = 0) {
  const { width, height } = itemDimensions(item);
  return {
    index: index + 1,
    status,
    reason,
    type: item.type || inferMediaType(item.url),
    width,
    height,
    source: item.source || "",
    platform: item.platform || platformFromUrl(item.url),
    url: item.url,
  };
}

function countBy(values, mapper) {
  const counts = new Map();
  values.forEach((value) => {
    const key = mapper(value) || "desconocido";
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));
}

function summarizeItemsForDebug(items) {
  const safeItems = Array.isArray(items) ? items : [];
  return {
    total: safeItems.length,
    images: safeItems.filter((item) => item.type === "image").length,
    videos: safeItems.filter((item) => item.type === "video").length,
    unknownDimensions: safeItems.filter((item) => {
      const { width, height } = itemDimensions(item);
      return !width && !height;
    }).length,
    sources: countBy(safeItems, (item) => item.source || "sin source"),
    platforms: countBy(safeItems, (item) => item.platform || platformFromUrl(item.url)),
  };
}

function summarizeReportRows(rows) {
  const safeRows = Array.isArray(rows) ? rows : [];
  return {
    total: safeRows.length,
    accepted: safeRows.filter((row) => row.status === "aceptada").length,
    filtered: safeRows.filter((row) => row.status === "filtrada").length,
    reasons: countBy(safeRows, (row) => `${row.status}: ${row.reason || "sin razon"}`),
    sources: countBy(safeRows, (row) => row.source || "sin source"),
  };
}

function captureSummaryForDebug(capture) {
  let parsed = null;
  try {
    parsed = JSON.parse(capture.body || "");
  } catch {
    parsed = null;
  }

  return {
    url: capture.url || parsed?.url || "",
    title: capture.title || parsed?.title || "",
    capturedAt: capture.capturedAt || "",
    bodyBytes: capture.bodyBytes || new Blob([capture.body || ""]).size,
    bodyChars: String(capture.body || "").length,
    captureMode: parsed?.captureMode || "",
    resources: Number(capture.resourceCount || parsed?.resourceUrlCount || parsed?.resources?.length || 0),
    performanceResources: Number(parsed?.performanceResourceCount || parsed?.performanceResources?.length || 0),
    elements: Number(capture.elementCount || parsed?.elementUrlCount || parsed?.elements?.length || 0),
    mediaElements: Number(capture.mediaElementCount || parsed?.mediaElementCount || parsed?.mediaElements?.length || 0),
    snapshots: Number(capture.snapshots || parsed?.snapshots || 0),
    scrollSteps: Number(capture.scrollSteps || parsed?.scrollSteps || 0),
  };
}

function compactReportRows(rows, limit = 30) {
  return rows.slice(0, limit).map((row) => ({
    status: row.status,
    reason: row.reason,
    type: row.type,
    resolution: row.width && row.height ? `${row.width}x${row.height}` : "desconocida",
    source: row.source,
    url: row.url,
  }));
}

function logCaptureDebug(stage, payload = {}) {
  if (typeof console === "undefined") return;

  const group = console.groupCollapsed || console.group;
  if (group) group.call(console, `[Media Local Gallery] Usar captura local - ${stage}`);
  else console.log(`[Media Local Gallery] Usar captura local - ${stage}`);

  console.log("fase", stage);
  if (payload.summary) console.log("resumen", payload.summary);
  if (payload.audit) console.log("audit", payload.audit);
  if (payload.items) console.log("items", summarizeItemsForDebug(payload.items));
  if (payload.reportRows) {
    const summary = summarizeReportRows(payload.reportRows);
    const filtered = payload.reportRows.filter((row) => row.status === "filtrada");
    console.log("reporte", summary);
    if (console.table) {
      console.table(summary.reasons);
      console.table(compactReportRows(filtered));
    }
    console.log("filtradas completas", filtered);
  }

  if (console.groupEnd && group) console.groupEnd();
}

function acceptedReportRows() {
  const rows = new Map();
  lastGalleryReport.forEach((row) => {
    if (row.status === "aceptada" && !rows.has(row.url)) rows.set(row.url, row);
  });
  return rows;
}

function updateReportRow(item, patch, acceptedRows) {
  const row = acceptedRows.get(item.url);
  if (row) {
    Object.assign(row, patch);
    return;
  }
  lastGalleryReport.push({ ...reportRowForItem(item, patch.status || "aceptada", patch.reason || "audit", 0), ...patch });
}

function buildGalleryReportText() {
  const rows =
    lastGalleryReport.length > 0
      ? lastGalleryReport
      : currentItems.map((item, index) => reportRowForItem(item, "aceptada", "sin reporte previo", index));
  const summary = summarizeReportRows(rows);
  const lines = [
    "Media Local Gallery - reporte",
    `Fecha: ${new Date().toISOString()}`,
    `Elementos en galeria: ${currentItems.length}`,
    `Filas auditadas: ${lastGalleryReport.length}`,
    `Aceptadas: ${summary.accepted}`,
    `Filtradas: ${summary.filtered}`,
    "",
    "resumen filtros",
    ...summary.reasons.map((entry) => `${entry.count}\t${entry.name}`),
    "",
    "status\ttipo\tresolucion\tsource\treason\turl",
  ];

  rows.forEach((row) => {
    const resolution = row.width && row.height ? `${row.width}x${row.height}` : "desconocida";
    lines.push([row.status, row.type, resolution, row.source, row.reason, row.url].join("\t"));
  });

  return `${lines.join("\n")}\n`;
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function hasBlocked540Dimension(item) {
  const { width, height } = itemDimensions(item);
  if (width === 540 || height === 540) return true;

  try {
    const url = new URL(item.url);
    const pathDimensions = dimensionsFromUrl(url.pathname);
    if (pathDimensions.width === 540 || pathDimensions.height === 540) return true;
    return [...url.searchParams.values()].some((value) => /(?:^|[^\d])(?:540x\d{2,5}|\d{2,5}x540)(?:[^\d]|$)/i.test(value));
  } catch {
    return false;
  }
}

function isLargeDownloadItem(item) {
  const { width, height } = itemDimensions(item);
  if (hasBlocked540Dimension(item)) return false;
  if (item.type === "video") return width === 0 || height === 0 || (width >= 500 && height >= 500);
  return width >= 500 && height >= 500;
}

function largeDownloadItems(items) {
  return items.filter(isLargeDownloadItem);
}

function qualityScore(result) {
  return qualityResultScore(result);
}

async function probeQualityCandidate(candidate) {
  if (isStaticPagesMode) {
    const item = mediaItemFromUrl(candidate.url, candidate.reason) || {
      url: candidate.url,
      previewUrl: displayPreviewUrl(candidate.url),
      type: inferMediaType(candidate.url),
      width: 0,
      height: 0,
      platform: platformFromUrl(candidate.url),
      source: candidate.reason,
    };
    const probe = await probeRealDimensions(item);
    if (!probe.ok || (item.type === "image" && (!probe.width || !probe.height))) {
      return {
        ok: false,
        candidate,
        status: 0,
        error: probe.error || "media no cargo en navegador",
      };
    }

    return {
      ok: true,
      candidate,
      probe: {
        url: candidate.url,
        width: probe.width || item.width || 0,
        height: probe.height || item.height || 0,
        contentLength: 0,
        contentType: item.type === "video" ? "video/browser" : "image/browser",
      },
    };
  }

  try {
    const response = await fetch(`/api/probe?url=${encodeURIComponent(candidate.url)}`, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) {
      return {
        ok: false,
        candidate,
        status: payload.status || response.status,
        error: payload.error || `HTTP ${response.status}`,
      };
    }
    return {
      ok: true,
      candidate,
      probe: payload,
    };
  } catch (error) {
    return {
      ok: false,
      candidate,
      status: 0,
      error: error.message,
    };
  }
}

function addFailureSample(samples, failure) {
  const message = failure.error || `HTTP ${failure.status || "sin respuesta"}`;
  if (!message || samples.has(message) || samples.size >= 3) return;
  samples.set(message, failure.candidate?.url || "");
}

function summarizeFailureSamples(samples) {
  return [...samples.keys()].slice(0, 2).join(" / ");
}

function successfulProbe(candidateResult) {
  if (!candidateResult?.ok) return null;
  return {
    candidate: candidateResult.candidate,
    probe: candidateResult.probe,
  };
}

// Desde esta prioridad los candidatos van de mayor a menor tamaño: el primero que responde gana.
const SIZE_ORDERED_PRIORITY = 55;

async function improveItemQuality(item) {
  const candidates = qualityCandidatesForItem(item);
  const results = [];
  const failureSamples = new Map();
  if (candidates.length < 2) return { item, improved: false, failureSummary: "" };

  for (let index = 0; index < candidates.length; index += 1) {
    const candidateResult = await probeQualityCandidate(candidates[index]);
    const probed = successfulProbe(candidateResult);
    if (probed) {
      results.push({ ...probed, index });
      if (candidates[index].priority >= SIZE_ORDERED_PRIORITY) break;
    } else {
      addFailureSample(failureSamples, candidateResult);
    }
  }

  if (results.length === 0) {
    return { item, improved: false, failureSummary: summarizeFailureSamples(failureSamples) };
  }

  const best = results.sort((a, b) => qualityScore(b) - qualityScore(a))[0];
  const bestUrl = best.probe.url || best.candidate.url;
  const improved = bestUrl !== item.url;
  const reason = best.candidate.reason === "actual" ? item.source : `${item.source || "media"}+${best.candidate.reason}`;

  return {
    item: {
      ...item,
      url: bestUrl,
      previewUrl: item.type === "image" ? displayPreviewUrl(bestUrl) : item.previewUrl,
      source: reason,
      width: best.probe.width || item.width || 0,
      height: best.probe.height || item.height || 0,
      byteSize: best.probe.contentLength || item.byteSize || 0,
      contentType: best.probe.contentType || item.contentType || "",
    },
    improved,
    failureSummary: summarizeFailureSamples(failureSamples),
  };
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

function probeImageDimensions(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    if ("fetchPriority" in img) img.fetchPriority = "low";
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      resolve({ width: 0, height: 0, ok: false, error: "timeout" });
    }, 9000);

    img.onload = () => {
      clearTimeout(timer);
      resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0, ok: true, error: "" });
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve({ width: 0, height: 0, ok: false, error: "image-load-error" });
    };
    img.src = url;
  });
}

function probeVideoDimensions(url) {
  return new Promise((resolve) => {
    if (/\.m3u8?(?:$|[?#])/i.test(url)) {
      resolve({ width: 0, height: 0, ok: false, error: "hls-skip" });
      return;
    }

    const video = document.createElement("video");
    const timer = setTimeout(() => {
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute("src");
      video.load();
      resolve({ width: 0, height: 0, ok: false, error: "timeout" });
    }, 9000);

    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => {
      clearTimeout(timer);
      resolve({ width: video.videoWidth || 0, height: video.videoHeight || 0, ok: true, error: "" });
      video.removeAttribute("src");
      video.load();
    };
    video.onerror = () => {
      if (retryVideoThroughProxy(video, url)) return;
      clearTimeout(timer);
      resolve({ width: 0, height: 0, ok: false, error: "video-metadata-error" });
    };
    video.src = playableVideoUrl(url);
  });
}

async function probeRealDimensions(item) {
  if (dimensionProbeCache.has(item.url)) return dimensionProbeCache.get(item.url);

  const probe =
    item.type === "video" ? probeVideoDimensions(item.url) : probeImageDimensions(item.url);
  dimensionProbeCache.set(item.url, probe);
  const result = await probe;
  dimensionProbeCache.set(item.url, result);
  return result;
}

function shouldProbeItemDimensions(item) {
  if (item.type !== "image" && item.type !== "video") return false;
  if (smallKnownReason(item)) return false;

  const { width, height } = itemDimensions(item);
  if (width > 540 && height > 540) return false;

  const urlDimensions = dimensionsFromUrl(item.url);
  if (urlDimensions.width > 540 && urlDimensions.height > 540) return false;

  return true;
}

async function auditGalleryDimensions(items, label = "galeria", options = {}) {
  const acceptedRows = acceptedReportRows();
  let measured = 0;
  let filtered = 0;
  let skipped = 0;
  let processed = 0;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

  const audited = await mapWithConcurrency(items, 6, async (item, index) => {
    const shouldProbe = shouldProbeItemDimensions(item);
    if (!shouldProbe) {
      const { width, height } = itemDimensions(item);
      if (width > 0 && height > 0) skipped += 1;
      processed += 1;
      if (processed % 24 === 0) {
        onProgress?.({ processed, total: items.length, measured, filtered, skipped });
        await yieldToBrowser();
      }
      return item;
    }

    const result = await probeRealDimensions(item);
    processed += 1;
    if (result.ok && result.width > 0 && result.height > 0) {
      measured += 1;
      const updated = {
        ...item,
        width: result.width,
        height: result.height,
        source: item.source?.includes("audit") ? item.source : `${item.source || "media"}+audit`,
      };
      updateReportRow(updated, {
        status: "aceptada",
        reason: `audit real ${result.width}x${result.height}`,
        width: result.width,
        height: result.height,
        source: updated.source,
      }, acceptedRows);
      if (processed % 12 === 0) {
        onProgress?.({ processed, total: items.length, measured, filtered, skipped });
        await yieldToBrowser();
      }
      return updated;
    }

    if (isPreviewProbeFailure(result) && !isResolvedVideo(item)) {
      filtered += 1;
      updateReportRow(item, {
        status: "filtrada",
        reason: `preview no disponible (${result.error || label})`,
      }, acceptedRows);
      if (processed % 12 === 0) {
        onProgress?.({ processed, total: items.length, measured, filtered, skipped });
        await yieldToBrowser();
      }
      return null;
    }

    updateReportRow(item, {
      status: "aceptada",
      reason: `audit sin dimension (${result.error || label})`,
    }, acceptedRows);
    if (processed % 12 === 0) {
      onProgress?.({ processed, total: items.length, measured, filtered, skipped });
      await yieldToBrowser();
    }
    return item;
  });

  const kept = [];
  audited.forEach((item, index) => {
    if (!item) return;
    const reason = smallKnownReason(item);
    if (reason) {
      filtered += 1;
      updateReportRow(item, {
        status: "filtrada",
        reason: `audit ${reason}`,
        width: itemDimensions(item).width,
        height: itemDimensions(item).height,
      }, acceptedRows);
      return;
    }
    kept.push(item);
  });

  return {
    items: sortMediaItems(kept),
    measured,
    filtered,
    skipped,
  };
}

function extensionForItem(item) {
  const fallback = item.type === "video" ? "mp4" : "jpg";
  const allowed = item.type === "video"
    ? new Set(["m3u", "m3u8", "m4v", "mov", "mp4", "webm"])
    : new Set(["avif", "gif", "jpg", "jpeg", "png", "webp"]);

  try {
    const match = new URL(item.url).pathname.match(/\.([a-z0-9]+)$/i);
    const ext = match?.[1]?.toLowerCase();
    if (ext && allowed.has(ext)) return ext === "jpeg" ? "jpg" : ext;
  } catch {
    // Keep fallback for malformed or extensionless media URLs.
  }

  return fallback;
}

function filenameFor(item, index) {
  const ext = extensionForItem(item);
  const shortcode = item.shortcode ? `-${item.shortcode}` : "";
  const sequence = carouselIndexForItem(item) || index + 1;
  return `${item.platform || "media"}${shortcode}-${String(sequence).padStart(2, "0")}.${ext}`;
}

function clickDownloadLink(href, filename = "", target = "") {
  const link = document.createElement("a");
  link.href = href;
  if (filename) link.download = filename;
  if (target) {
    link.target = target;
    link.rel = "noreferrer";
  }
  document.body.append(link);
  link.click();
  link.remove();
}

const corsBlockedHosts = new Set();

async function fetchDirectBlob(url) {
  const { hostname, protocol } = new URL(url);
  if (corsBlockedHosts.has(hostname) || /\.m3u8?(?:$|[?#])/i.test(url)) return null;
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
    const isMedia = /^(?:image|video)\/|octet-stream/i.test(response.headers.get("content-type") || "");
    if (response.ok && (isMedia || protocol === "data:")) return await response.blob();
  } catch {
    corsBlockedHosts.add(hostname);
  }
  return null;
}

async function fetchProxied(query) {
  const response = await fetch(`/api/download?${new URLSearchParams(query)}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `HTTP ${response.status}`);
  }
  return response;
}

// Directo del CDN cuando permite CORS; si no, por el proxy. Un HLS llega ya unido (local) o como lista de segmentos (Worker).
async function fetchDownloadBlob({ url, filename }) {
  const direct = await fetchDirectBlob(url);
  if (direct) return { blob: direct, filename };

  const response = await fetchProxied({ url, filename });
  let blob;
  if (response.headers.get("content-type")?.includes("json")) {
    const { hls } = await response.json();
    blob = await joinParts(
      hls.parts,
      async (part) => (await fetchDirectBlob(part)) || (await fetchProxied({ url: part, part: 1 })).blob(),
      hls.contentType,
    );
  } else {
    blob = await response.blob();
  }
  const hlsExtension = /mp2t/i.test(blob.type) ? ".ts" : ".mp4";
  return { blob, filename: filename.replace(/\.m3u8?$/i, hlsExtension) };
}

// Arma la mayor resolución uniendo imagen y sonido, y comprueba que se pueda reproducir antes de entregarla.
async function buildHdBlob({ url, audioUrl, width, height }, filename) {
  const files = await Promise.all([url, audioUrl].filter(Boolean).map(async (track) => {
    const { blob } = await fetchDownloadBlob({ url: track, filename });
    return new Uint8Array(await blob.arrayBuffer());
  }));
  const blob = mergeTracks(files);
  const objectUrl = URL.createObjectURL(blob);
  const probe = await probeVideoDimensions(objectUrl);
  URL.revokeObjectURL(objectUrl);
  if (!probe.ok || probe.width !== width) throw new Error("el video unido no se puede reproducir");
  return { blob, filename: filename.replace(/(\.\w+)$/, `-${Math.min(width, height)}p$1`), hd: true };
}

// Si la mejor versión no se puede armar, entrega el archivo de siempre.
async function fetchBestBlob({ hd, ...file }) {
  if (hd) {
    try {
      return await buildHdBlob(hd, file.filename);
    } catch (error) {
      console.warn("Sin versión HD, bajo la normal:", error);
    }
  }
  return fetchDownloadBlob(file);
}

async function downloadVideo(url, requestedName, hd = null) {
  setMessage("Bajando y uniendo el video...");
  try {
    const { blob, filename, hd: isHd } = await fetchBestBlob({ url, filename: requestedName, hd });
    const objectUrl = URL.createObjectURL(blob);
    clickDownloadLink(objectUrl, filename);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    setMessage(`Video listo: ${filename}.${hd && !isHd ? " La mejor versión no se pudo armar; es la normal." : ""}`);
  } catch (error) {
    setMessage(`No pude descargar el video: ${error.message}`, true);
  }
}

async function downloadStaticItem(item, index) {
  const filename = filenameFor(item, index);
  try {
    const response = await fetch(item.url, { mode: "cors", credentials: "omit", cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob.size) throw new Error("blob vacio");
    const objectUrl = URL.createObjectURL(blob);
    clickDownloadLink(objectUrl, filename);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return { ok: true, direct: false };
  } catch {
    clickDownloadLink(item.url, filename, "_blank");
    return { ok: true, direct: true };
  }
}

async function downloadStaticItems(items) {
  let direct = 0;
  for (let index = 0; index < items.length; index += 1) {
    setMessage(`Descargando en Pages... ${index + 1}/${items.length}`);
    const result = await downloadStaticItem(items[index], index);
    if (result.direct) direct += 1;
    await new Promise((resolve) => setTimeout(resolve, 180));
  }

  setMessage(
    direct > 0
      ? `Intente descargar ${items.length} elemento(s). ${direct} se abrieron como enlace directo porque el CDN bloqueo CORS.`
      : `Descargando ${items.length} elemento(s) desde Pages.`,
    false,
  );
}

function viewerCaptionFor(item, index, totalItems = currentItems.length || index + 1) {
  const total = totalItems || index + 1;
  const carouselPosition = carouselPositionLabel(item, galleryViewItems.length ? galleryViewItems : currentItems);
  const prefix = carouselPosition ? `Carrusel ${carouselPosition} · ` : "";
  return `${prefix}${item.type === "video" ? "Video" : "Imagen"} ${index + 1}/${total}`;
}

function clampZoom(value) {
  return Math.min(5, Math.max(0.05, Number(value) || 1));
}

function viewerNaturalSize() {
  const media = viewerState.media;
  const item = viewerState.item || {};
  return {
    width: Number(media?.naturalWidth || item.width || 1200),
    height: Number(media?.naturalHeight || item.height || 1200),
  };
}

function viewerStageSize() {
  return {
    width: Math.max(1, elements.viewerStage.clientWidth),
    height: Math.max(1, elements.viewerStage.clientHeight),
  };
}

function viewerFitScale() {
  const size = viewerNaturalSize();
  const stage = viewerStageSize();
  return Math.min(1, stage.width / size.width, stage.height / size.height);
}

function centeredViewerPosition(scale) {
  const size = viewerNaturalSize();
  const stage = viewerStageSize();
  return {
    x: (stage.width - size.width * scale) / 2,
    y: (stage.height - size.height * scale) / 2,
  };
}

function clampViewerPosition(x = viewerState.x, y = viewerState.y, scale = viewerState.zoom) {
  const size = viewerNaturalSize();
  const stage = viewerStageSize();
  const width = size.width * scale;
  const height = size.height * scale;

  return {
    x: width <= stage.width ? (stage.width - width) / 2 : Math.min(0, Math.max(stage.width - width, x)),
    y: height <= stage.height ? (stage.height - height) / 2 : Math.min(0, Math.max(stage.height - height, y)),
  };
}

function applyViewerTransform() {
  const media = viewerState.media;
  if (!media || viewerState.item?.type === "video") return;

  media.style.transform = `translate3d(${viewerState.x}px, ${viewerState.y}px, 0) scale(${viewerState.zoom})`;
  updateViewerControls();
}

function resetViewerPan() {
  viewerState.pan = null;
  elements.viewerStage.classList.remove("is-panning");
}

function updateViewerFrameSize() {
  const frame = viewerState.frame;
  if (!frame) return;
  frame.style.width = `${elements.viewerStage.clientWidth}px`;
  frame.style.height = `${elements.viewerStage.clientHeight}px`;
}

function updateViewerControls() {
  const isOpen = !elements.viewer.hidden;
  const isImage = viewerState.item?.type !== "video";
  const items = viewerState.items.length > 0 ? viewerState.items : currentItems;
  const hasMany = items.length > 1;

  elements.viewerPrev.disabled = !isOpen || !hasMany || viewerState.index <= 0;
  elements.viewerNext.disabled = !isOpen || !hasMany || viewerState.index >= items.length - 1;
  elements.viewerZoomOut.disabled = !isOpen || !isImage || viewerState.fit;
  elements.viewerZoomReset.disabled = !isOpen || !isImage || viewerState.fit;
  elements.viewerZoomIn.disabled = !isOpen || !isImage;
  elements.viewerZoomValue.textContent = isImage
    ? viewerState.fit
      ? "Ajustado"
      : `${Math.round(viewerState.zoom * 100)}%`
    : "Video";
  elements.viewerOriginal.href = viewerState.item?.url || "#";
}

function fitViewerMedia() {
  if (!viewerState.media || viewerState.item?.type === "video") return;

  resetViewerPan();
  viewerState.fit = true;
  viewerState.fitScale = viewerFitScale();
  viewerState.zoom = viewerState.fitScale;
  const position = centeredViewerPosition(viewerState.zoom);
  viewerState.x = position.x;
  viewerState.y = position.y;
  elements.viewerStage.classList.remove("is-zoomed");
  viewerState.media.style.width = `${viewerNaturalSize().width}px`;
  viewerState.media.style.height = "auto";
  viewerState.media.style.maxWidth = "none";
  viewerState.media.style.maxHeight = "none";
  updateViewerFrameSize();
  applyViewerTransform();
}

function setViewerZoom(nextZoom, anchor = null) {
  if (!viewerState.media || viewerState.item?.type === "video") return;

  const rect = elements.viewerStage.getBoundingClientRect();
  const point = anchor || {
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  const localX = point.clientX - rect.left;
  const localY = point.clientY - rect.top;
  const imageX = (localX - viewerState.x) / viewerState.zoom;
  const imageY = (localY - viewerState.y) / viewerState.zoom;
  const nextScale = clampZoom(nextZoom);

  viewerState.fit = false;
  viewerState.zoom = nextScale;
  viewerState.x = localX - imageX * nextScale;
  viewerState.y = localY - imageY * nextScale;
  Object.assign(viewerState, clampViewerPosition());
  elements.viewerStage.classList.toggle("is-zoomed", viewerState.zoom > viewerState.fitScale + 0.01);
  applyViewerTransform();
}

function zoomViewerBy(multiplier, anchor = null) {
  if (!viewerState.media || viewerState.item?.type === "video") return;

  const nextZoom = viewerState.zoom * multiplier;
  if (nextZoom <= viewerState.fitScale * 1.02) {
    fitViewerMedia();
    return;
  }
  setViewerZoom(nextZoom, anchor);
}

function refreshViewerLayout() {
  if (elements.viewer.hidden || !viewerState.media || viewerState.item?.type === "video") return;
  updateViewerFrameSize();
  if (viewerState.fit) {
    fitViewerMedia();
    return;
  }

  Object.assign(viewerState, clampViewerPosition());
  applyViewerTransform();
}

function wheelZoomFactor(event) {
  const lineHeight = 16;
  const pageHeight = Math.max(elements.viewerStage.clientHeight, 1);
  const delta =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? event.deltaY * lineHeight
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? event.deltaY * pageHeight
        : event.deltaY;
  return Math.min(1.18, Math.max(0.84, Math.exp(-delta * 0.0008)));
}

function startViewerPan(event) {
  if (
    elements.viewer.hidden ||
    viewerState.fit ||
    viewerState.item?.type === "video" ||
    event.button !== 0 ||
    event.target !== viewerState.media
  ) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  viewerState.pan = {
    pointerId: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    startX: viewerState.x,
    startY: viewerState.y,
    moved: false,
  };
  elements.viewerStage.classList.add("is-panning");
  elements.viewerStage.setPointerCapture?.(event.pointerId);
}

function moveViewerPan(event) {
  const pan = viewerState.pan;
  if (!pan || pan.pointerId !== event.pointerId) return;

  event.preventDefault();
  const deltaX = event.clientX - pan.x;
  const deltaY = event.clientY - pan.y;
  if (Math.abs(deltaX) > 2 || Math.abs(deltaY) > 2) pan.moved = true;

  const position = clampViewerPosition(pan.startX + deltaX, pan.startY + deltaY);
  viewerState.x = position.x;
  viewerState.y = position.y;
  applyViewerTransform();
}

function endViewerPan(event) {
  const pan = viewerState.pan;
  if (!pan || pan.pointerId !== event.pointerId) return;

  if (pan.moved) {
    event.preventDefault();
    event.stopPropagation();
    viewerState.suppressClick = true;
    setTimeout(() => {
      viewerState.suppressClick = false;
    }, 0);
  }
  elements.viewerStage.releasePointerCapture?.(event.pointerId);
  resetViewerPan();
}

function goToViewerItem(offset) {
  const items = viewerState.items.length > 0 ? viewerState.items : currentItems;
  if (elements.viewer.hidden || items.length === 0) return;
  const nextIndex = viewerState.index + offset;
  if (nextIndex < 0 || nextIndex >= items.length) return;
  openMediaViewer(items[nextIndex], nextIndex, items);
}

function openMediaViewer(item, index, items = currentItems) {
  const returnFocus = elements.viewer.hidden ? document.activeElement : viewerState.returnFocus;
  elements.viewerStage.textContent = "";
  elements.viewerStage.classList.remove("is-zoomed", "is-panning");
  const frame = document.createElement("div");
  frame.className = "viewer-frame";
  const media = item.type === "video" ? document.createElement("video") : document.createElement("img");

  if (item.type === "video") media.addEventListener("error", () => retryVideoThroughProxy(media, item.url));
  media.src = item.type === "video" ? playableVideoUrl(item.url) : item.url;
  if (item.type === "video") {
    media.poster = item.previewUrl && item.previewUrl !== item.url ? item.previewUrl : "";
    media.controls = true;
    media.autoplay = true;
    media.playsInline = true;
    if (item.audioUrl) {
      const audio = document.createElement("audio");
      audio.addEventListener("error", () => retryVideoThroughProxy(audio, item.audioUrl));
      audio.src = playableVideoUrl(item.audioUrl);
      audio.preload = "auto";
      audio.hidden = true;
      const syncAudio = () => {
        if (Math.abs(audio.currentTime - media.currentTime) > 0.2) audio.currentTime = media.currentTime;
      };
      media.addEventListener("play", () => {
        syncAudio();
        audio.volume = media.volume;
        audio.muted = media.muted;
        void audio.play().catch(() => {});
      });
      media.addEventListener("pause", () => audio.pause());
      media.addEventListener("seeking", syncAudio);
      media.addEventListener("timeupdate", syncAudio);
      media.addEventListener("volumechange", () => {
        audio.volume = media.volume;
        audio.muted = media.muted;
      });
      media.addEventListener("ended", () => audio.pause());
      frame.append(audio);
    }
  } else {
    media.alt = item.caption || viewerCaptionFor(item, index);
    media.decoding = "async";
    media.addEventListener("load", fitViewerMedia, { once: true });
    media.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      if (viewerState.fit) {
        setViewerZoom(1);
      } else {
        fitViewerMedia();
      }
    });
  }

  media.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  viewerState = {
    item,
    index,
    media,
    frame,
    items,
    zoom: 1,
    fitScale: 1,
    x: 0,
    y: 0,
    fit: true,
    pan: null,
    suppressClick: false,
    returnFocus,
  };
  frame.append(media);
  elements.viewerStage.append(frame);
  elements.viewerCaption.textContent = viewerCaptionFor(item, index, items.length);
  const expiresAt = linkExpiry(item.url);
  elements.viewerExpiry.hidden = !expiresAt;
  elements.viewerExpiry.textContent = !expiresAt
    ? ""
    : expiresAt <= Date.now()
      ? "El enlace ya caducó: captura de nuevo"
      : `El enlace caduca el ${new Date(expiresAt).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
  elements.viewer.hidden = false;
  elements.viewer.setAttribute("aria-hidden", "false");
  document.body.classList.add("viewer-open");
  fitViewerMedia();
  updateViewerControls();
  elements.viewer.focus({ preventScroll: true });
}

function closeMediaViewer() {
  const returnFocus = viewerState.returnFocus;
  elements.viewer.hidden = true;
  elements.viewer.setAttribute("aria-hidden", "true");
  elements.viewerStage.textContent = "";
  elements.viewerStage.classList.remove("is-zoomed", "is-panning");
  elements.viewerCaption.textContent = "";
  document.body.classList.remove("viewer-open");
  viewerState = {
    item: null,
    index: -1,
    media: null,
    frame: null,
    items: [],
    zoom: 1,
    fitScale: 1,
    x: 0,
    y: 0,
    fit: true,
    pan: null,
    suppressClick: false,
    returnFocus: null,
  };
  updateViewerControls();
  if (returnFocus?.focus) {
    returnFocus.focus({ preventScroll: true });
  }
}

function trapViewerFocus(event) {
  const focusable = [...elements.viewer.querySelectorAll("button:not(:disabled), a[href]:not([aria-disabled='true'])")].filter(
    (node) => node.offsetParent !== null,
  );
  if (focusable.length === 0) {
    event.preventDefault();
    elements.viewer.focus({ preventScroll: true });
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function configureDownloadLink(download, item, filename, options = {}) {
  const mediaUrl = options.url || item.url;
  const label = options.label || "Descargar";
  const ariaLabel = options.ariaLabel || `Descargar ${item.type === "video" ? "video" : "imagen"}`;
  download.textContent = label;
  download.setAttribute("aria-label", ariaLabel);

  if (isStaticPagesMode) {
    download.href = mediaUrl;
    download.removeAttribute("download");
    download.target = "_blank";
    download.rel = "noreferrer";
  } else {
    download.href = `/api/download?url=${encodeURIComponent(mediaUrl)}&filename=${encodeURIComponent(filename)}`;
    download.download = filename;
    download.removeAttribute("target");
    download.removeAttribute("rel");
  }

  download.addEventListener("click", (event) => {
    event.stopPropagation();
    const joinsHls = !isLocalServerMode && /\.m3u8?(?:$|[?#])/i.test(mediaUrl);
    if (isStaticPagesMode || (!joinsHls && !options.hd)) return;
    event.preventDefault();
    void downloadVideo(mediaUrl, filename, options.hd);
  });
}

function coverDownloadForItem(item) {
  if (item.type !== "video") return "";
  return imagePreviewUrl(item.coverUrl) || imagePreviewUrl(item.previewUrl);
}

function coverFilenameFor(item, index, coverUrl) {
  const ext = extensionForItem({ ...item, type: "image", url: coverUrl });
  const shortcode = item.shortcode ? `-${item.shortcode}` : "";
  const sequence = carouselIndexForItem(item) || index + 1;
  return `${item.platform || "media"}${shortcode}-${String(sequence).padStart(2, "0")}-portada.${ext}`;
}

function itemKey(item) {
  return canonicalMediaUrl(item?.url || "") || item?.url || "";
}

function filteredReportCount(pattern) {
  return lastGalleryReport.filter((row) => row.status === "filtrada" && pattern.test(row.reason || "")).length;
}

function isHighResolutionItem(item) {
  const { width, height } = itemDimensions(item);
  return width >= 1000 || height >= 1000 || Number(item.byteSize || 0) >= 1_000_000;
}

function itemOrientation(item) {
  const { width, height } = itemDimensions(item);
  if (!width || !height) return "unknown";
  const ratio = width / height;
  if (ratio > 1.08) return "horizontal";
  if (ratio < 0.92) return "vertical";
  return "square";
}

function itemStatusLabel(item) {
  if (item.loadError) return "Fallo carga";
  const { width, height } = item.hd || itemDimensions(item);
  const parts = [];
  parts.push(item.type === "video" ? "Video" : "Foto");
  if (isHighResolutionItem(item)) parts.push("HD");
  if (item.source && /\+(?!audit\b)|atajo|cdn:|pinterest:|x:|linkedin:|tumblr:/i.test(item.source)) {
    parts.push("Mejorada");
  }
  if (width && height) parts.push(`${width}x${height}`);
  if (!width && !height) parts.push("Sin medir");
  return parts.join(" · ");
}

function matchesGalleryFilters(item) {
  if (galleryFilters.type !== "all" && item.type !== galleryFilters.type) return false;
  if (galleryFilters.category !== "all" && (item.category || inferCategory(item)) !== galleryFilters.category) return false;

  const orientation = itemOrientation(item);
  if (galleryFilters.orientation !== "all" && orientation !== galleryFilters.orientation) return false;

  if (galleryFilters.quality === "hd" && !isHighResolutionItem(item)) return false;
  if (galleryFilters.quality === "unknown") {
    const { width, height } = itemDimensions(item);
    if (width || height) return false;
  }

  if (galleryFilters.search) {
    const haystack = [item.caption, item.shortcode, item.platform, item.source, item.category, item.filename]
      .filter(Boolean).join(" ").toLocaleLowerCase("es");
    if (!haystack.includes(galleryFilters.search)) return false;
  }

  return true;
}

function filteredGalleryItems() {
  return currentItems.filter(matchesGalleryFilters);
}

function completeGalleryExtraCount() {
  return Math.max(0, completeGalleryItems.length - cleanGalleryItems.length);
}

function canUseCompleteGallery() {
  return completeGalleryItems.length > 0 && (completeGalleryExtraCount() > 0 || cleanGalleryItems.length === 0);
}

function activeGalleryItems() {
  return galleryMode === "complete" ? completeGalleryItems : cleanGalleryItems;
}

function setGallerySources(cleanItems, completeItems = cleanItems, preferredMode = "clean") {
  resetGalleryFilters();
  cleanGalleryItems = Array.isArray(cleanItems) ? cleanItems : [];
  completeGalleryItems = Array.isArray(completeItems) && completeItems.length > 0 ? completeItems : cleanGalleryItems;
  galleryMode = preferredMode === "complete" && completeGalleryItems.length > 0 ? "complete" : "clean";
  if (galleryMode === "clean" && cleanGalleryItems.length === 0 && completeGalleryItems.length > 0) {
    galleryMode = "complete";
  }
  currentItems = activeGalleryItems();
}

function mergeGalleryItemsByKey(baseItems, updatedItems) {
  const updates = new Map();
  updatedItems.forEach((item) => updates.set(itemKey(item), item));
  return baseItems.map((item) => updates.get(itemKey(item)) || item);
}

function setCleanGalleryItems(items) {
  cleanGalleryItems = Array.isArray(items) ? items : [];
  if (galleryMode === "clean") currentItems = cleanGalleryItems;
}

function setCompleteGalleryItems(items) {
  completeGalleryItems = Array.isArray(items) ? items : [];
  if (galleryMode === "complete") currentItems = completeGalleryItems;
}

function renderActiveGallery() {
  renderGallery(activeGalleryItems());
}

function refreshRenderedSelection() {
  elements.gallery.querySelectorAll(".media-card[data-item-key]").forEach((card) => {
    const selected = selectedItemKeys.has(card.dataset.itemKey);
    const select = card.querySelector(".media-select");
    card.classList.toggle("is-selected", selected);
    if (select) {
      select.setAttribute("aria-label", selected ? "Quitar de seleccion" : "Seleccionar para ZIP");
      select.setAttribute("aria-pressed", String(selected));
    }
  });
  scheduleGalleryControlsUpdate();
}

function scheduleGallerySelectionRefresh() {
  if (gallerySelectionRequest) return;
  gallerySelectionRequest = requestAnimationFrame(() => {
    gallerySelectionRequest = 0;
    refreshRenderedSelection();
  });
}

function updateGalleryModeButtons() {
  const extraCount = completeGalleryExtraCount();
  const completeAvailable = canUseCompleteGallery();
  elements.galleryModeChips.forEach((chip) => {
    const mode = chip.dataset.galleryMode || "clean";
    const active = mode === galleryMode;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", String(active));
    if (mode === "complete") {
      chip.disabled = !completeAvailable;
      chip.textContent = extraCount > 0 ? `Completa +${extraCount}` : "Completa";
    }
  });
}

function resetGalleryFilters() {
  galleryFilters.type = "all";
  galleryFilters.orientation = "all";
  galleryFilters.quality = "all";
  galleryFilters.category = "all";
  galleryFilters.search = "";
  if (elements.gallerySearch) elements.gallerySearch.value = "";
}

function setGalleryMode(mode) {
  if (mode === "complete" && !canUseCompleteGallery()) return;
  const nextMode = mode === "complete" ? "complete" : "clean";
  if (galleryMode === nextMode) return;
  galleryMode = nextMode;
  if (galleryMode === "complete") resetGalleryFilters();
  renderActiveGallery();
  if (galleryMode === "complete") {
    const extraCount = completeGalleryExtraCount();
    setMessage(
      `Vista completa activa: ${completeGalleryItems.length} elemento(s) capturados${extraCount ? `, incluyendo ${extraCount} filtrado(s)` : ""}.`,
    );
  } else {
    setMessage(`Vista limpia activa: ${cleanGalleryItems.length} elemento(s) utiles.`);
  }
}

function selectedItems() {
  return currentItems.filter((item) => selectedItemKeys.has(itemKey(item)));
}

function visibleSelectedItems() {
  return galleryViewItems.filter((item) => selectedItemKeys.has(itemKey(item)));
}

function zipSourceItems() {
  const picked = selectedItems();
  return picked.length > 0 ? picked : galleryViewItems;
}

function zipCandidateItems() {
  return largeDownloadItems(zipSourceItems());
}

function syncSelectedItems() {
  const valid = new Set(currentItems.map(itemKey));
  selectedItemKeys = new Set([...selectedItemKeys].filter((key) => valid.has(key)));
}

function galleryStatsText() {
  const total = currentItems.length;
  const visible = galleryViewItems.length;
  const videos = galleryViewItems.filter((item) => item.type === "video").length;
  const hd = galleryViewItems.filter(isHighResolutionItem).length;
  const carouselGroups = new Set(galleryViewItems.map(carouselGroupKey).filter(Boolean));
  const unknown = galleryViewItems.filter((item) => {
    const { width, height } = itemDimensions(item);
    return !width && !height;
  }).length;
  const thumbnails = filteredReportCount(/thumbnail|dimension <=540|miniatura/i);
  const resourceNoise = filteredReportCount(/performance sin elemento visible/i);
  const pieces = [
    `${visible}/${total} visibles`,
    `${hd} HD`,
    `${videos} videos`,
    `${unknown} sin medir`,
  ];
  if (galleryMode === "complete") pieces.unshift("vista completa");
  if (galleryMode === "complete" && completeGalleryExtraCount() > 0) {
    pieces.push(`${completeGalleryExtraCount()} filtrados incluidos`);
  }
  if (thumbnails) pieces.push(`${thumbnails} miniaturas filtradas`);
  if (resourceNoise) pieces.push(`${resourceNoise} recursos invisibles filtrados`);
  if (carouselGroups.size) pieces.push(`${carouselGroups.size} carrusel${carouselGroups.size === 1 ? "" : "es"} ligado${carouselGroups.size === 1 ? "" : "s"}`);
  if (galleryViewItems.length > GALLERY_VIRTUALIZE_AT) pieces.push("render virtualizado activo");
  return pieces.join(" · ");
}

function auditSummaryText(audit) {
  const thumbnails = filteredReportCount(/thumbnail|dimension <=540|miniatura/i);
  const previewFailures = filteredReportCount(/preview no disponible/i);
  const resourceNoise = filteredReportCount(/performance sin elemento visible/i);
  const filteredParts = [];
  if (thumbnails) filteredParts.push(`${thumbnails} miniatura${thumbnails === 1 ? "" : "s"}`);
  if (previewFailures) filteredParts.push(`${previewFailures} preview${previewFailures === 1 ? "" : "s"} sin carga`);
  if (resourceNoise) filteredParts.push(`${resourceNoise} recurso${resourceNoise === 1 ? "" : "s"} invisible${resourceNoise === 1 ? "" : "s"}`);

  return [
    `Auditadas ${audit.measured} resolucion${audit.measured === 1 ? "" : "es"} reales${audit.skipped ? `; ${audit.skipped} ya venian medidas` : ""}`,
    filteredParts.length ? `filtradas ${filteredParts.join(", ")}` : `filtradas ${audit.filtered} miniatura${audit.filtered === 1 ? "" : "s"}`,
  ].join("; ");
}

async function runGalleryAudit(items, label = "galeria") {
  const auditId = ++activeAuditId;
  const total = items.length;
  if (total === 0) return;

  let lastProgressMessage = 0;
  try {
    await yieldToPaint();
    if (auditId !== activeAuditId) return;
    const audit = await auditGalleryDimensions(items, label, {
      onProgress(progress) {
        if (auditId !== activeAuditId) return;
        const now = performance.now();
        if (now - lastProgressMessage < 280 && progress.processed < progress.total) return;
        lastProgressMessage = now;
        setMessage(
          `Galeria usable: ${total} elemento(s). Refinando dimensiones en segundo plano... ${progress.processed}/${progress.total}`,
        );
      },
    });

    if (auditId !== activeAuditId) return;
    setCleanGalleryItems(audit.items);
    setCompleteGalleryItems(mergeGalleryItemsByKey(completeGalleryItems, audit.items));
    renderActiveGallery();
    const cleanCount = cleanGalleryItems.length;
    const displayedCount = currentItems.length;
    setMessage(
      galleryMode === "complete"
        ? `Vista completa lista: ${displayedCount} elemento(s) capturados. ${auditSummaryText(audit)}.`
        : cleanCount > 0
          ? `${label === "capture" ? "Captura" : "Galeria manual"} lista: ${cleanCount} elemento(s) utiles. ${auditSummaryText(audit)}.`
          : `${label === "capture" ? "La captura" : "La galeria manual"} no trajo media util. ${auditSummaryText(audit)}.`,
      cleanCount === 0 && displayedCount === 0,
    );
  } catch (error) {
    if (auditId !== activeAuditId) return;
    setMessage(`La galeria ya esta usable, pero fallo el audit de dimensiones: ${error.message}`, true);
  }
}

function updateFilterButtons() {
  elements.filterChips.forEach((chip) => {
    const active = galleryFilters[chip.dataset.filterGroup] === chip.dataset.filterValue;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", String(active));
  });
}

function getUniqueCategories(items = []) {
  const set = new Set();
  (items || []).forEach((i) => {
    const c = i && i.category ? i.category : inferCategory(i);
    if (c) set.add(c);
  });
  const order = ["Perfil", "Publicación", "Carrusel", "Highlights", "Stories", "Reels", "Etiquetados", "Screenshot", "Otro"];
  return Array.from(set).sort((a, b) => {
    const ai = order.indexOf(a);
    const bi = order.indexOf(b);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    return a.localeCompare(b);
  });
}

function normalizeCategoryFilterForItems(items = []) {
  if (galleryFilters.category === "all") return;
  if (!getUniqueCategories(items).includes(galleryFilters.category)) {
    galleryFilters.category = "all";
  }
}

function jumpToCategory(category) {
  const list = galleryViewItems.length ? galleryViewItems : currentItems;
  const idx = list.findIndex((it) => (it.category || "Otro") === category);
  if (idx < 0) return;

  const metrics = galleryGridMetrics(list.length);
  const row = Math.floor(idx / metrics.columns);
  const targetScroll = Math.max(0, row * metrics.rowHeight - 140);

  elements.gallery.scrollTo({ top: targetScroll, behavior: "smooth" });
  scheduleGalleryWindowRender();

  setTimeout(() => {
    const key = itemKey(list[idx]);
    const card = elements.gallery.querySelector(`.media-card[data-item-key="${key}"]`);
    if (card) {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add("category-jump-highlight");
      setTimeout(() => card.classList.remove("category-jump-highlight"), 1300);
    }
  }, 180);
}

function populateCategorySelector() {
  const ctrl = elements.categoryControl;
  const rail = elements.categoryRail;
  const pop = elements.categoryPopover;
  if (!ctrl || !rail || !pop) return;

  const cats = getUniqueCategories(currentItems);
  rail.replaceChildren();
  pop.replaceChildren();
  pop.hidden = false;

  if (cats.length <= 1) {
    ctrl.hidden = true;
    galleryFilters.category = "all";
    return;
  }
  ctrl.hidden = false;
  if (galleryFilters.category !== "all" && !cats.includes(galleryFilters.category)) {
    galleryFilters.category = "all";
  }

  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = galleryFilters.category === "all" ? "is-active" : "";
  allBtn.setAttribute("aria-pressed", String(galleryFilters.category === "all"));
  appendCategoryButtonContent(allBtn, "Todas las secciones", currentItems.length);
  allBtn.addEventListener("click", () => {
    if (galleryFilters.category === "all") return;
    galleryFilters.category = "all";
    renderGallery();
  });
  pop.append(allBtn);

  cats.forEach((cat) => {
    const count = currentItems.filter((it) => (it.category || inferCategory(it)) === cat).length;
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = `category-mark${galleryFilters.category === cat ? " is-active" : ""}`;
    mark.title = `${cat} (${count})`;
    mark.setAttribute("aria-label", `Mostrar ${cat}, ${count} elemento${count === 1 ? "" : "s"}`);
    mark.setAttribute("aria-pressed", String(galleryFilters.category === cat));
    mark.addEventListener("click", () => {
      galleryFilters.category = galleryFilters.category === cat ? "all" : cat;
      renderGallery();
    });
    rail.append(mark);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = galleryFilters.category === cat ? "is-active" : "";
    btn.setAttribute("aria-pressed", String(galleryFilters.category === cat));
    appendCategoryButtonContent(btn, cat, count);
    btn.addEventListener("click", (ev) => {
      ev.stopImmediatePropagation();
      galleryFilters.category = galleryFilters.category === cat ? "all" : cat;
      renderGallery();
    });
    pop.append(btn);
  });
}

function setupCategoryRailDisclosure() {
  const ctrl = elements.categoryControl;
  if (!ctrl) return;

  let closeTimer = 0;
  const open = () => {
    clearTimeout(closeTimer);
    ctrl.classList.add("is-open");
  };
  const close = () => {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => ctrl.classList.remove("is-open"), 120);
  };

  ctrl.addEventListener("mouseenter", open);
  ctrl.addEventListener("mouseleave", close);
  ctrl.addEventListener("focusin", open);
  ctrl.addEventListener("focusout", () => {
    closeTimer = setTimeout(() => {
      if (!ctrl.contains(document.activeElement)) ctrl.classList.remove("is-open");
    }, 120);
  });
}

function updateGalleryControls() {
  const selected = selectedItems();
  const selectedVisible = visibleSelectedItems();
  const zipCount = zipCandidateItems().length;
  const hiddenByFilter = Math.max(0, currentItems.length - galleryViewItems.length);
  const everyVisibleSelected =
    galleryViewItems.length > 0 && galleryViewItems.every((item) => selectedItemKeys.has(itemKey(item)));
  const hasActionableOutput = currentItems.length > 0 || lastGalleryReport.length > 0;

  elements.actionRow.hidden = !hasActionableOutput;
  elements.galleryToolbar.hidden = currentItems.length === 0;
  elements.galleryEmpty.hidden = currentItems.length === 0 || galleryViewItems.length > 0;
  elements.resultsCount.textContent = selected.length
    ? `${galleryViewItems.length} visibles · ${selected.length} seleccionados`
    : `${galleryViewItems.length} ${galleryViewItems.length === 1 ? "elemento" : "elementos"}${hiddenByFilter ? ` · ${hiddenByFilter} ocultos` : ""}`;
  elements.selectionSummary.textContent = selected.length
    ? `${selected.length} seleccionado${selected.length === 1 ? "" : "s"}${selectedVisible.length !== selected.length ? ` · ${selectedVisible.length} visible${selectedVisible.length === 1 ? "" : "s"}` : ""}`
    : "Sin seleccion";
  elements.clearSelection.disabled = selected.length === 0;
  elements.selectVisible.disabled = galleryViewItems.length === 0;
  elements.selectVisible.textContent = everyVisibleSelected ? "Quitar visibles" : "Seleccionar visibles";
  elements.copyAll.disabled = currentItems.length === 0 || zipSourceItems().length === 0;
  elements.loadCapture.disabled = !hasServerApi;
  elements.upgradeQuality.disabled = currentItems.length === 0;
  elements.downloadLarge.disabled = zipCount === 0;
  elements.downloadLarge.textContent = selected.length > 0
    ? zipCount > 0
      ? isStaticPagesMode
        ? `Descargar ${zipCount} directas`
        : `Descargar ${zipCount} ZIP`
      : "Sin elegibles ZIP"
    : isStaticPagesMode
      ? "Descargar directas >500"
      : "Descargar >500 ZIP";
  elements.downloadReport.disabled = currentItems.length === 0 && lastGalleryReport.length === 0;
  elements.galleryStats.textContent = currentItems.length ? galleryStatsText() : "";
  updateGalleryModeButtons();
  updateFilterButtons();
}

function galleryGridMetrics(total) {
  const gap = 10;
  const minWidth = window.matchMedia("(max-width: 620px)").matches ? 150 : 176;
  const width = Math.max(elements.gallery.clientWidth || 0, minWidth);
  const columns = Math.max(1, Math.floor((width + gap) / (minWidth + gap)));
  const cardWidth = Math.max(minWidth, (width - gap * (columns - 1)) / columns);
  const rowHeight = cardWidth + gap;
  const totalRows = Math.ceil(total / columns);
  const totalHeight = totalRows > 0 ? totalRows * rowHeight - gap : 0;
  return { columns, gap, cardWidth, rowHeight, totalRows, totalHeight };
}

function spacer(height) {
  const node = document.createElement("div");
  node.className = "gallery-spacer";
  node.style.height = `${Math.max(0, Math.round(height))}px`;
  return node;
}

// Instagram rechaza algunos videos (historias) cuando los pide otro sitio; por el proxy sí llegan.
const proxyOnlyVideos = new Set();

function playableVideoUrl(url) {
  return proxyOnlyVideos.has(url) ? `/api/download?url=${encodeURIComponent(url)}` : url;
}

function retryVideoThroughProxy(video, url) {
  if (isStaticPagesMode || video.dataset.proxied || !/^https:/i.test(url) || /\.m3u8?(?:$|[?#])/i.test(url)) return false;
  video.dataset.proxied = "true";
  proxyOnlyVideos.add(url);
  video.src = playableVideoUrl(url);
  return true;
}

function mediaSourceForItem(item) {
  return item.type === "video" ? playableVideoUrl(item.url) : item.previewUrl || item.url;
}

function mediaPosterForItem(item) {
  return item.type === "video" ? imagePreviewUrl(item.previewUrl) : "";
}

function imagePreviewUrl(value) {
  return value && inferMediaType(value) === "image" ? value : "";
}

function ensureLazyMediaObserver() {
  if (!("IntersectionObserver" in window)) return null;
  if (lazyMediaObserver) return lazyMediaObserver;

  lazyMediaObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        loadLazyMedia(entry.target);
      });
    },
    { root: null, rootMargin: GALLERY_LAZY_ROOT_MARGIN, threshold: 0.01 },
  );
  return lazyMediaObserver;
}

function loadLazyMedia(media) {
  const src = media.dataset.src;
  if (!src) return;

  lazyMediaObserver?.unobserve(media);
  media.classList.remove("is-lazy");
  if (media.tagName === "VIDEO") {
    const poster = media.dataset.poster || "";
    if (poster) media.poster = poster;
    if (media.getAttribute("src") !== src) media.src = src;
    media.load();
  } else if (media.getAttribute("src") !== src) {
    media.src = src;
  }

  delete media.dataset.src;
  delete media.dataset.poster;
}

function releaseGalleryCard(node) {
  node.querySelectorAll("img, video").forEach((media) => {
    lazyMediaObserver?.unobserve(media);
  });
}

function syncGalleryCardCacheVersion() {
  if (galleryCardCacheVersion === galleryRenderVersion) return;

  galleryCardCache.forEach(releaseGalleryCard);
  elements.gallery.replaceChildren();
  galleryCardCache = new Map();
  galleryActiveCardKeys = new Set();
  galleryCardCacheVersion = galleryRenderVersion;
  lazyMediaObserver?.disconnect();
  lazyMediaObserver = null;
}

function galleryCardCacheKey(item, index) {
  return `${galleryRenderVersion}:${itemKey(item) || index}`;
}

function pruneGalleryCardCache(activeKeys) {
  if (galleryCardCache.size <= GALLERY_CARD_CACHE_LIMIT) return;

  for (const [key, node] of galleryCardCache) {
    if (activeKeys.has(key)) continue;
    releaseGalleryCard(node);
    galleryCardCache.delete(key);
    if (galleryCardCache.size <= GALLERY_CARD_CACHE_LIMIT) return;
  }
}

function attachLazyMedia(media, item, index) {
  const src = mediaSourceForItem(item);
  if (!src) return;

  media.dataset.src = src;
  if (item.type === "image" && item.url && item.url !== src) {
    media.dataset.fallbackSrc = item.url;
  } else {
    delete media.dataset.fallbackSrc;
  }
  delete media.dataset.triedFallback;
  const poster = mediaPosterForItem(item);
  if (poster) media.dataset.poster = poster;
  const alreadyLoaded = loadedGalleryMediaSources.has(src);
  const alreadyFailed = failedGalleryMediaSources.has(src);
  if (alreadyFailed) item.loadError = true;
  media.classList.toggle("is-lazy", !alreadyLoaded && !alreadyFailed);
  media.classList.toggle("is-loaded", alreadyLoaded);
  if (alreadyFailed) return;

  const eager = index < GALLERY_EAGER_MEDIA_COUNT;
  const observer = ensureLazyMediaObserver();
  if (eager || alreadyLoaded || !observer) {
    loadLazyMedia(media);
  } else {
    observer.observe(media);
  }
}

function loadNearbyGalleryMedia() {
  const minY = -GALLERY_IMMEDIATE_LOAD_MARGIN;
  const maxY = window.innerHeight + GALLERY_IMMEDIATE_LOAD_MARGIN;
  elements.gallery.querySelectorAll("img.is-lazy, video.is-lazy").forEach((media) => {
    const card = media.closest(".media-card");
    const rect = card?.getBoundingClientRect();
    if (!rect || (rect.bottom >= minY && rect.top <= maxY)) loadLazyMedia(media);
  });
}

function createMediaCard(item, index) {
  const node = elements.template.content.firstElementChild.cloneNode(true);
  const preview = node.querySelector(".preview");
  const download = document.createElement("a");
  const coverDownload = document.createElement("a");
  const select = document.createElement("button");
  const status = document.createElement("span");
  const error = document.createElement("div");
  const retry = document.createElement("button");
  const filename = filenameFor(item, index);
  const key = itemKey(item);
  const carouselKey = carouselGroupKey(item);

  preview.classList.add("m-clickable");
  node.dataset.itemKey = key;
  node.classList.toggle("is-selected", selectedItemKeys.has(key));
  node.classList.toggle("is-error", Boolean(item.loadError));
  if (carouselKey) {
    const previousKey = carouselGroupKey(galleryViewItems[index - 1]);
    const nextKey = carouselGroupKey(galleryViewItems[index + 1]);
    const carouselPosition = carouselPositionLabel(item, galleryViewItems);
    const thread = document.createElement("span");
    thread.className = "media-thread";
    thread.textContent = carouselPosition;
    thread.setAttribute("aria-label", `Carrusel ${carouselPosition}`);

    node.classList.add("is-carousel-item");
    node.classList.toggle("is-carousel-start", previousKey !== carouselKey);
    node.classList.toggle("is-carousel-end", nextKey !== carouselKey);
    node.classList.toggle("is-carousel-single", previousKey !== carouselKey && nextKey !== carouselKey);
    node.dataset.carouselKey = carouselKey;
    node.dataset.carouselIndex = String(carouselIndexForItem(item));
    node.dataset.carouselTotal = String(carouselTotalForItem(item, galleryViewItems));
    preview.append(thread);
  }

  const cat = item.category || inferCategory(item);
  node.dataset.category = cat || "Otro";
  node.setAttribute("aria-label", viewerCaptionFor(item, index, galleryViewItems.length));
  node.title = [
    viewerCaptionFor(item, index, galleryViewItems.length),
    itemStatusLabel(item),
    item.platform,
    item.source,
  ]
    .filter(Boolean)
    .join(" / ");
  preview.addEventListener("click", () => openMediaViewer(item, index, galleryViewItems));

  select.className = "media-select";
  select.type = "button";
  select.setAttribute("aria-label", selectedItemKeys.has(key) ? "Quitar de seleccion" : "Seleccionar para ZIP");
  select.setAttribute("aria-pressed", String(selectedItemKeys.has(key)));
  select.addEventListener("click", (event) => {
    event.stopPropagation();
    if (selectedItemKeys.has(key)) {
      selectedItemKeys.delete(key);
    } else {
      selectedItemKeys.add(key);
    }
    refreshRenderedSelection();
  });
  preview.append(select);

  status.className = "media-status";
  status.textContent = itemStatusLabel(item);
  preview.append(status);

  let media;
  if (item.type === "video") {
    media = document.createElement("video");
    media.controls = false;
    media.muted = true;
    media.playsInline = true;
    media.preload = mediaPosterForItem(item) ? "metadata" : "auto";
  } else {
    media = document.createElement("img");
    media.alt = item.caption || viewerCaptionFor(item, index, galleryViewItems.length);
    media.loading = index < GALLERY_EAGER_MEDIA_COUNT ? "eager" : "lazy";
    media.decoding = "async";
    if ("fetchPriority" in media) media.fetchPriority = index < 8 ? "high" : "low";
  }

  media.addEventListener("error", () => {
    if (item.type === "video" && retryVideoThroughProxy(media, item.url)) return;
    const fallbackSrc = media.dataset.fallbackSrc || "";
    const failedSrc = media.currentSrc || media.src || media.dataset.src || mediaSourceForItem(item);
    if (failedSrc) failedGalleryMediaSources.add(failedSrc);
    if (
      item.type === "image" &&
      fallbackSrc &&
      !failedGalleryMediaSources.has(fallbackSrc) &&
      media.dataset.triedFallback !== "true" &&
      media.getAttribute("src") !== fallbackSrc
    ) {
      media.dataset.triedFallback = "true";
      media.src = fallbackSrc;
      return;
    }

    item.loadError = true;
    node.classList.add("is-error");
    status.textContent = itemStatusLabel(item);
    error.hidden = false;
  });
  media.addEventListener("load", () => {
    item.loadError = false;
    failedGalleryMediaSources.delete(media.currentSrc || media.src || mediaSourceForItem(item));
    loadedGalleryMediaSources.add(media.currentSrc || media.src || mediaSourceForItem(item));
    media.classList.add("is-loaded");
    if (item.type === "image" && media.naturalWidth && media.naturalHeight && (!item.width || !item.height)) {
      item.width = media.naturalWidth;
      item.height = media.naturalHeight;
      dimensionProbeCache.set(item.url, { width: item.width, height: item.height, ok: true, error: "" });
    }
    node.classList.remove("is-error");
    status.textContent = itemStatusLabel(item);
    error.hidden = true;
    scheduleGalleryControlsUpdate();
  });
  media.addEventListener("loadedmetadata", () => {
    if (item.type !== "video") return;
    item.loadError = false;
    failedGalleryMediaSources.delete(media.currentSrc || media.src || mediaSourceForItem(item));
    loadedGalleryMediaSources.add(media.currentSrc || media.src || mediaSourceForItem(item));
    media.classList.add("is-loaded");
    if (media.videoWidth && media.videoHeight && (!item.width || !item.height)) {
      item.width = media.videoWidth;
      item.height = media.videoHeight;
      dimensionProbeCache.set(item.url, { width: item.width, height: item.height, ok: true, error: "" });
      status.textContent = itemStatusLabel(item);
      scheduleGalleryControlsUpdate();
    }
  });
  media.addEventListener("loadeddata", () => {
    if (item.type !== "video" || mediaPosterForItem(item) || media.currentTime > 0) return;
    const previewTime = Number.isFinite(media.duration) && media.duration > 0
      ? Math.min(0.1, media.duration / 20)
      : 0.05;
    try {
      media.currentTime = previewTime;
      media.pause();
    } catch {
      // Some remote streams do not allow seeking before enough data is buffered.
    }
  });
  preview.append(media);
  attachLazyMedia(media, item, index);
  node.classList.toggle("is-error", Boolean(item.loadError));
  status.textContent = itemStatusLabel(item);

  error.className = "media-error";
  error.hidden = !item.loadError;
  error.innerHTML = "<span>No cargo este item</span>";
  retry.className = "tertiary";
  retry.type = "button";
  retry.textContent = "Reintentar";
  retry.addEventListener("click", (event) => {
    event.stopPropagation();
    item.loadError = false;
    error.hidden = true;
    node.classList.remove("is-error");
    const src = mediaSourceForItem(item);
    lazyMediaObserver?.unobserve(media);
    media.removeAttribute("src");
    failedGalleryMediaSources.delete(src);
    delete media.dataset.triedFallback;
    media.classList.remove("is-loaded");
    if (item.type === "video") media.load();
    requestAnimationFrame(() => {
      media.dataset.src = src;
      const poster = mediaPosterForItem(item);
      if (poster) media.dataset.poster = poster;
      loadLazyMedia(media);
    });
  });
  error.append(retry);
  preview.append(error);

  download.className = "download-link";
  configureDownloadLink(download, item, filename, { hd: item.hd });
  if (item.hd && !isStaticPagesMode) {
    const compatible = document.createElement("a");
    const { width, height } = itemDimensions(item);
    compatible.className = "download-link compatible-download-link";
    configureDownloadLink(compatible, item, filename, {
      label: `${Math.min(width, height)}p`,
      ariaLabel: "Descargar la versión normal, que abre en cualquier reproductor",
    });
    compatible.title = "Versión normal: abre en cualquier reproductor";
    preview.append(compatible);
  }
  const coverUrl = coverDownloadForItem(item);
  if (coverUrl) {
    coverDownload.className = "download-link cover-download-link";
    configureDownloadLink(coverDownload, item, coverFilenameFor(item, index, coverUrl), {
      url: coverUrl,
      label: "Portada",
      ariaLabel: "Descargar portada del video",
    });
    preview.append(coverDownload);
  }
  preview.append(download);
  return node;
}

function placeVirtualCard(node, index, metrics) {
  const row = Math.floor(index / metrics.columns);
  const column = index % metrics.columns;
  const x = column * (metrics.cardWidth + metrics.gap);
  const y = row * metrics.rowHeight;
  node.style.width = `${metrics.cardWidth}px`;
  node.style.height = `${metrics.cardWidth}px`;
  node.style.setProperty("--gallery-card-transform", `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`);
}

function renderGalleryWindow() {
  galleryRenderRequest = 0;
  syncGalleryCardCacheVersion();

  const total = galleryViewItems.length;
  if (total === 0) {
    galleryWindowSignature = `empty:${galleryRenderVersion}`;
    galleryCardCache.forEach(releaseGalleryCard);
    galleryCardCache.clear();
    galleryActiveCardKeys.clear();
    elements.gallery.classList.remove("is-virtual");
    elements.gallery.style.height = "";
    elements.gallery.replaceChildren();
    return;
  }

  const fragment = document.createDocumentFragment();
  const activeKeys = new Set();
  const shouldVirtualize = total > GALLERY_VIRTUALIZE_AT;
  let startIndex = 0;
  let endIndex = total;
  let metrics = null;

  if (shouldVirtualize) {
    metrics = galleryGridMetrics(total);
    const galleryTop = elements.gallery.getBoundingClientRect().top + window.scrollY;
    const viewportTop = window.scrollY;
    const viewportBottom = viewportTop + window.innerHeight;
    const rawStartRow = Math.max(0, Math.floor((viewportTop - galleryTop) / metrics.rowHeight) - GALLERY_OVERSCAN_ROWS);
    const rawEndRow = Math.min(
      metrics.totalRows,
      Math.ceil((viewportBottom - galleryTop) / metrics.rowHeight) + GALLERY_OVERSCAN_ROWS,
    );
    const startRow = Math.max(0, Math.floor(rawStartRow / GALLERY_WINDOW_ROW_STEP) * GALLERY_WINDOW_ROW_STEP);
    const endRow = Math.min(
      metrics.totalRows,
      Math.ceil(rawEndRow / GALLERY_WINDOW_ROW_STEP) * GALLERY_WINDOW_ROW_STEP,
    );

    startIndex = Math.max(0, startRow * metrics.columns);
    endIndex = Math.min(total, endRow * metrics.columns);

    const signature = [
      "virtual",
      galleryRenderVersion,
      total,
      startIndex,
      endIndex,
      metrics.columns,
      Math.round(metrics.cardWidth),
      Math.round(metrics.totalHeight),
    ].join(":");
    if (signature === galleryWindowSignature) {
      return;
    }
    galleryWindowSignature = signature;
    elements.gallery.classList.add("is-virtual");
    elements.gallery.style.height = `${Math.ceil(metrics.totalHeight)}px`;
  } else {
    const signature = `full:${galleryRenderVersion}:${total}`;
    if (signature === galleryWindowSignature) {
      return;
    }
    galleryWindowSignature = signature;
    elements.gallery.classList.remove("is-virtual");
    elements.gallery.style.height = "";
  }

  galleryViewItems.slice(startIndex, endIndex).forEach((item, offset) => {
    const index = startIndex + offset;
    const key = galleryCardCacheKey(item, index);
    let card = galleryCardCache.get(key);
    if (!card) {
      card = createMediaCard(item, index);
      galleryCardCache.set(key, card);
    }
    activeKeys.add(key);
    if (metrics) placeVirtualCard(card, index, metrics);
    if (card.parentElement !== elements.gallery || !galleryActiveCardKeys.has(key)) {
      fragment.append(card);
    }
  });

  if (shouldVirtualize) {
    galleryActiveCardKeys.forEach((key) => {
      if (activeKeys.has(key)) return;
      const card = galleryCardCache.get(key);
      if (!card) return;
      releaseGalleryCard(card);
      card.remove();
    });
    if (fragment.childNodes.length > 0) {
      elements.gallery.append(fragment);
    }
    loadNearbyGalleryMedia();
    galleryActiveCardKeys = activeKeys;
  } else {
    elements.gallery.replaceChildren(fragment);
    galleryActiveCardKeys = activeKeys;
    loadNearbyGalleryMedia();
  }
  pruneGalleryCardCache(activeKeys);
}

function scheduleGalleryWindowRender() {
  if (galleryRenderRequest) return;
  galleryRenderRequest = requestAnimationFrame(renderGalleryWindow);
}

function renderGallery(items = currentItems) {
  currentItems = items;
  syncSelectedItems();
  normalizeCategoryFilterForItems(currentItems);
  galleryViewItems = filteredGalleryItems();
  galleryRenderVersion += 1;
  galleryWindowSignature = "";
  updateGalleryControls();
  populateCategorySelector();
  scheduleGalleryWindowRender();
}

elements.filterChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    const group = chip.dataset.filterGroup;
    if (!group) return;
    const nextValue = chip.dataset.filterValue || "all";
    if (galleryFilters[group] === nextValue) return;
    galleryFilters[group] = nextValue;
    renderGallery();
  });
});

elements.gallerySearch?.addEventListener("input", () => {
  galleryFilters.search = elements.gallerySearch.value.trim().toLocaleLowerCase("es");
  renderGallery();
});

elements.galleryModeChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    setGalleryMode(chip.dataset.galleryMode || "clean");
  });
});

elements.selectVisible.addEventListener("click", () => {
  const everyVisibleSelected =
    galleryViewItems.length > 0 && galleryViewItems.every((item) => selectedItemKeys.has(itemKey(item)));
  galleryViewItems.forEach((item) => {
    const key = itemKey(item);
    if (everyVisibleSelected) {
      selectedItemKeys.delete(key);
    } else {
      selectedItemKeys.add(key);
    }
  });
  scheduleGallerySelectionRefresh();
});

elements.clearSelection.addEventListener("click", () => {
  selectedItemKeys.clear();
  scheduleGallerySelectionRefresh();
});

window.addEventListener(
  "scroll",
  () => {
    if (galleryViewItems.length > GALLERY_VIRTUALIZE_AT) scheduleGalleryWindowRender();
  },
  { passive: true },
);
window.addEventListener("resize", () => {
  scheduleGalleryWindowRender();
  refreshViewerLayout();
});

elements.parseSource.addEventListener("click", async () => {
  const raw = elements.sourceInput.value;
  if (!raw.trim()) {
    setMessage("Pega primero HTML, JSON, source o URLs de la pagina.", true);
    return;
  }

  setMessage("Buscando media y resolviendo enlaces conocidos...");
  activeAuditId += 1;
  activeResolveId += 1;
  await yieldToBrowser();
  const parsed = parseMediaDetailed(raw);
  const items = parsed.items;
  selectedItemKeys.clear();
  setGallerySources(items, parsed.allItems);
  renderActiveGallery();
  if (currentItems.length === 0) {
    setMessage("No encontre media util.", true);
    return;
  }
  setMessage(
    galleryMode === "complete"
      ? `Galeria manual completa: ${currentItems.length} elemento(s) capturados.`
      : `Galeria manual usable: ${items.length} elemento(s). Refinando dimensiones en segundo plano...`,
  );
  void resolveAndMergePageMedia(raw, "source");
  void runGalleryAudit(items, "source");
});

// Bonus: allow dropping a file directly onto the textarea (HTML source or screenshot image)
if (elements.sourceInput) {
  elements.sourceInput.addEventListener("dragover", (e) => e.preventDefault());
  elements.sourceInput.addEventListener("drop", async (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (/\.(html?|htm)$/i.test(f.name) || /html|text/i.test(f.type || "")) {
      const text = await f.text();
      elements.sourceInput.value = text.slice(0, 2_000_000);
      elements.parseSource.click();
    } else if (/^image\//i.test(f.type || "") || /\.(png|jpe?g|webp)$/i.test(f.name)) {
      await processImageFiles([f]);
    }
  });
}

function setMessageForSource(label, count) {
  setMessage(
    count > 0
      ? `${label}: ${count} elemento(s).${label.includes("screenshot") ? " (miniaturas de la captura; para HD usa la extensión)" : ""}`
      : "No encontré media útil en el archivo.",
    count === 0,
  );
}

async function processSourceText(raw, label = "manual") {
  if (!raw || !raw.trim()) return;
  setMessage("Procesando fuente...");
  activeAuditId += 1;
  activeResolveId += 1;
  await yieldToBrowser();
  const parsed = parseMediaDetailed(raw);
  const items = parsed.items;
  selectedItemKeys.clear();
  setGallerySources(items, parsed.allItems);
  renderActiveGallery();
  if (currentItems.length === 0) {
    setMessage("No encontré media útil.", true);
    return;
  }
  setMessage(
    galleryMode === "complete"
      ? `${label}: ${currentItems.length} elemento(s).`
      : `${label}: ${items.length} elemento(s). Refinando...`,
  );
  void resolveAndMergePageMedia(raw, label.toLowerCase());
  void runGalleryAudit(items, label.toLowerCase());
}

async function processHtmlFile(file) {
  try {
    const text = await file.text();
    await processSourceText(text, `Archivo ${file.name}`);
  } catch (e) {
    setMessage(`No pude leer el archivo HTML: ${e.message}`, true);
  }
}

async function processImageFiles(files) {
  if (!files || files.length === 0) return;
  setMessage("Analizando captura(s) de pantalla...");
  const allTiles = [];
  for (const f of files) {
    try {
      const tiles = await extractInstagramGridFromScreenshot(f);
      allTiles.push(...tiles);
    } catch (e) {
      setMessage(`Error con ${f.name}: ${e.message}`, true);
    }
  }
  if (allTiles.length === 0) {
    setMessage("No pude extraer fotos de la(s) imagen(es).", true);
    return;
  }
  // Feed directly as gallery items (data: URLs)
  selectedItemKeys.clear();
  const items = allTiles.map((t) => ({ ...t, category: t.category || inferCategory(t, "screenshot") }));
  // For screenshots we don't have "structured" vs clean the same way, use as-is
  setGallerySources(items, items);
  renderActiveGallery();
  setMessageForSource("Captura de pantalla", currentItems.length);
  // No X resolve or remote audit makes sense here; still allow local dimension probing on the data URLs
  void runGalleryAudit(items, "screenshot");
}

function setupFileHandling() {
  if (!elements.fileDropZone) return;

  const zone = elements.fileDropZone;

  function highlight(on) {
    zone.classList.toggle("dragover", on);
  }

  zone.addEventListener("dragenter", (e) => { e.preventDefault(); highlight(true); });
  zone.addEventListener("dragover", (e) => { e.preventDefault(); highlight(true); });
  zone.addEventListener("dragleave", () => highlight(false));
  zone.addEventListener("drop", async (e) => {
    e.preventDefault();
    highlight(false);
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;

    const htmlFiles = files.filter((f) => /\.(html?|htm)$/i.test(f.name) || /html|text/i.test(f.type));
    const imageFiles = files.filter((f) => /^image\//i.test(f.type) || /\.(png|jpe?g|webp|gif)$/i.test(f.name));

    if (htmlFiles.length > 0) {
      await processHtmlFile(htmlFiles[0]); // first html wins
    } else if (imageFiles.length > 0) {
      await processImageFiles(imageFiles);
    } else {
      setMessage("Tipo de archivo no soportado. Usa .html o imágenes.", true);
    }
  });

  // Buttons
  if (elements.chooseHtml && elements.fileInputHtml) {
    elements.chooseHtml.addEventListener("click", () => elements.fileInputHtml.click());
    elements.fileInputHtml.addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (f) await processHtmlFile(f);
      e.target.value = ""; // allow re-select same file
    });
  }

  if (elements.chooseScreenshot && elements.fileInputImage) {
    elements.chooseScreenshot.addEventListener("click", () => elements.fileInputImage.click());
    elements.fileInputImage.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length) await processImageFiles(files);
      e.target.value = "";
    });
  }

  // Also allow clicking the whole zone to pick image (common case)
  zone.addEventListener("click", (e) => {
    // Avoid triggering when clicking the explicit buttons
    if (e.target.closest("button")) return;
    elements.fileInputImage?.click();
  });
}

setupFileHandling();
setupCategoryRailDisclosure();

async function readCapture() {
  if (!isLocalServerMode) {
    const { capture } = await sendExtensionMessage(EXTENSION_ID, { type: "instakeep:capture" }).catch(() => {
      throw new Error("no encontré la extensión 0.3 o posterior. Instálala o actualízala desde Extensión.");
    });
    return capture || { ok: false };
  }
  const response = await fetch("/api/capture", { cache: "no-store" });
  const capture = await response.json();
  if (!response.ok) throw new Error(capture.error || `HTTP ${response.status}`);
  return capture;
}

elements.loadCapture.addEventListener("click", async () => {
  if (needsLocalServer("Usar captura")) return;

  let capture;
  try {
    capture = await readCapture();
  } catch (error) {
    setMessage(`No pude leer la captura: ${error.message}`, true);
    return;
  }

  if (!capture.ok || !capture.body) {
    setMessage("Todavia no hay captura. Abre la publicacion y pulsa Capturar pestana actual en la extension.", true);
    return;
  }

  logCaptureDebug("captura recibida", { summary: captureSummaryForDebug(capture) });

  setMessage("Leyendo captura y resolviendo enlaces X si aparecen...");
  activeAuditId += 1;
  activeResolveId += 1;
  await yieldToBrowser();
  const parsed = parseMediaDetailed(capture.body);
  const items = parsed.items;
  logCaptureDebug("despues de parse", { items, allItems: parsed.allItems, reportRows: lastGalleryReport });
  selectedItemKeys.clear();
  setGallerySources(items, parsed.allItems);
  renderActiveGallery();
  if (currentItems.length === 0) {
    setMessage("La captura no trajo media util.", true);
    return;
  }
  setMessage(
    galleryMode === "complete"
      ? `Captura completa: ${currentItems.length} elemento(s) capturados.`
      : `Captura usable: ${items.length} elemento(s). Refinando dimensiones en segundo plano...`,
  );
  void resolveAndMergePageMedia(capture.body, "capture");
  void runGalleryAudit(items, "capture").then(() => {
    logCaptureDebug("despues de audit", { items: currentItems, reportRows: lastGalleryReport });
  });
});

elements.upgradeQuality.addEventListener("click", async () => {
  if (currentItems.length === 0) return;
  activeAuditId += 1;
  activeResolveId += 1;

  const controls = [
    elements.parseSource,
    elements.loadCapture,
    elements.upgradeQuality,
    elements.downloadLarge,
    elements.downloadReport,
    elements.copyAll,
    elements.clearAll,
  ];
  controls.forEach((control) => {
    control.disabled = true;
  });

  let completed = 0;
  let improved = 0;
  const failureSamples = new Set();
  const qualitySourceItems = currentItems;

  try {
    const results = await mapWithConcurrency(qualitySourceItems, 3, async (item, index) => {
      const result = await improveItemQuality(item);
      completed += 1;
      if (result.improved) improved += 1;
      if (result.failureSummary && failureSamples.size < 3) failureSamples.add(result.failureSummary);
      setMessage(`Buscando maxima calidad${isStaticPagesMode ? " en navegador" : ""}... ${completed}/${qualitySourceItems.length}`);
      return result.item;
    });

    const improvedItems = sortMediaItems(dedupeItems(results));
    if (galleryMode === "complete") {
      setCompleteGalleryItems(improvedItems);
      setCleanGalleryItems(sortMediaItems(filterSmallKnownItems(improvedItems)));
    } else {
      const nextCleanItems = sortMediaItems(filterSmallKnownItems(improvedItems));
      setCleanGalleryItems(nextCleanItems);
      setCompleteGalleryItems(mergeGalleryItemsByKey(completeGalleryItems, nextCleanItems));
    }
    renderActiveGallery();
    const failureText = [...failureSamples].filter(Boolean).slice(0, 2).join(" / ");
    setMessage(
      improved > 0
        ? `Mejore ${improved} de ${results.length} elemento(s).${isStaticPagesMode ? " En Pages se valida por carga real en el navegador, sin proxy." : " Si alguno sigue pequeno, esa pagina solo expuso miniaturas o el CDN rechazo la variante HD."}`
        : `Revise las URLs, pero no encontre variantes de mayor calidad que carguen.${failureText ? ` Motivo visto: ${failureText}.` : ""}`,
      improved === 0,
    );
  } catch (error) {
    setMessage(`No pude mejorar la calidad: ${error.message}`, true);
  } finally {
    elements.parseSource.disabled = false;
    elements.clearAll.disabled = false;
    if (!isStaticPagesMode) elements.loadCapture.disabled = false;
    renderActiveGallery();
  }
});

elements.downloadLarge.addEventListener("click", async () => {
  const zipItems = zipCandidateItems();
  const selectedCount = selectedItems().length;
  if (zipItems.length === 0) {
    setMessage("No hay elementos descargables en la vista actual: imagenes >=500 x 500 o videos, siempre sin dimension 540.", true);
    return;
  }

  if (isStaticPagesMode) {
    await downloadStaticItems(zipItems);
    return;
  }

  const controls = [
    elements.parseSource,
    elements.loadCapture,
    elements.upgradeQuality,
    elements.downloadLarge,
    elements.downloadReport,
    elements.copyAll,
    elements.clearAll,
  ];
  controls.forEach((control) => {
    control.disabled = true;
  });

  try {
    setMessage(`Bajando ${zipItems.length} elemento(s)${selectedCount ? " seleccionados" : " visibles"}...`);
    const files = zipItems.map((item, index) => ({ url: item.url, filename: filenameFor(item, index), hd: item.hd }));
    const stamp = new Date().toISOString().slice(0, 10);
    let withoutHd = 0;
    const { downloaded, failures, parts } = await zipDownloads(files, {
      async fetchBlob(file) {
        const result = await fetchBestBlob(file);
        if (file.hd && !result.hd) withoutHd += 1;
        return result;
      },
      onProgress: (done, total) => setMessage(`Armando ZIP... ${done}/${total}`),
      onPart(blob, part) {
        const objectUrl = URL.createObjectURL(blob);
        clickDownloadLink(objectUrl, `instakeep-${stamp}${part > 1 ? `-parte-${part}` : ""}.zip`);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
      },
    });
    setMessage(
      downloaded === 0
        ? "Ningún archivo respondió. Los enlaces de la captura pueden haber vencido: vuelve a capturar."
        : `ZIP listo con ${downloaded} elemento(s)${parts > 1 ? ` en ${parts} partes` : ""}.${failures.length ? ` ${failures.length} fallaron; la lista va dentro.` : ""}${withoutHd ? ` ${withoutHd} video(s) van en versión normal porque la mejor no se pudo armar.` : ""}`,
      downloaded === 0,
    );
  } catch (error) {
    setMessage(`No pude preparar el ZIP: ${error.message}`, true);
  } finally {
    elements.parseSource.disabled = false;
    elements.clearAll.disabled = false;
    if (!isStaticPagesMode) elements.loadCapture.disabled = false;
    updateGalleryControls();
  }
});

elements.downloadReport.addEventListener("click", async () => {
  if (currentItems.length === 0 && lastGalleryReport.length === 0) {
    setMessage("Todavia no hay reporte. Usa Mostrar galeria o Usar captura local primero.", true);
    return;
  }

  const report = buildGalleryReportText();
  downloadTextFile(`media-local-gallery-report-${Date.now()}.txt`, report);
  setMessage("Reporte TXT generado en el navegador; no guarde historial local.");
});

elements.copyAll.addEventListener("click", async () => {
  const items = zipSourceItems();
  if (items.length === 0) return;
  await navigator.clipboard.writeText(items.map((item) => item.url).join("\n"));
  setMessage(selectedItemKeys.size > 0 ? "URLs seleccionadas copiadas." : "URLs visibles copiadas.");
});

elements.clearAll.addEventListener("click", () => {
  activeAuditId += 1;
  activeResolveId += 1;
  elements.sourceInput.value = "";
  setGallerySources([], [], "clean");
  lastGalleryReport = [];
  selectedItemKeys.clear();
  renderActiveGallery();
  setMessage("");
  if (isLocalServerMode) {
    fetch("/api/capture", { method: "DELETE" }).catch(() => {});
  } else {
    sendExtensionMessage(EXTENSION_ID, { type: "instakeep:clear-capture" }).catch(() => {});
  }
});

elements.viewerClose.addEventListener("click", closeMediaViewer);
elements.viewerPrev.addEventListener("click", () => goToViewerItem(-1));
elements.viewerNext.addEventListener("click", () => goToViewerItem(1));
elements.viewerZoomOut.addEventListener("click", () => zoomViewerBy(0.8));
elements.viewerZoomReset.addEventListener("click", fitViewerMedia);
elements.viewerZoomIn.addEventListener("click", () => zoomViewerBy(1.25));
elements.viewerCopyUrl.addEventListener("click", async () => {
  if (!viewerState.item?.url) return;
  await navigator.clipboard.writeText(viewerState.item.url);
  setMessage(`URL copiada: ${elements.viewerCaption.textContent}`);
});
elements.viewer.addEventListener("click", (event) => {
  if (event.target === elements.viewer) closeMediaViewer();
});
elements.viewerStage.addEventListener("click", (event) => {
  if (viewerState.suppressClick) {
    event.preventDefault();
    event.stopPropagation();
    viewerState.suppressClick = false;
    return;
  }
  if (event.target === elements.viewerStage || event.target === viewerState.frame) closeMediaViewer();
});
elements.viewerStage.addEventListener("pointerdown", startViewerPan);
elements.viewerStage.addEventListener("pointermove", moveViewerPan);
elements.viewerStage.addEventListener("pointerup", endViewerPan);
elements.viewerStage.addEventListener("pointercancel", endViewerPan);
elements.viewerStage.addEventListener(
  "wheel",
  (event) => {
    if (elements.viewer.hidden || viewerState.item?.type === "video") return;
    event.preventDefault();
    zoomViewerBy(wheelZoomFactor(event));
  },
  { passive: false },
);
document.addEventListener("keydown", (event) => {
  if (elements.viewer.hidden) return;

  if (event.key === "Tab") {
    trapViewerFocus(event);
    return;
  }

  if (event.key === "Escape") {
    closeMediaViewer();
    return;
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    goToViewerItem(-1);
    return;
  }

  if (event.key === "ArrowRight") {
    event.preventDefault();
    goToViewerItem(1);
    return;
  }

  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    zoomViewerBy(1.25);
    return;
  }

  if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    zoomViewerBy(0.8);
    return;
  }

  if (event.key === "0") {
    event.preventDefault();
    fitViewerMedia();
  }
});

if (isStaticPagesMode) {
  const privacyStatus = document.querySelector("#privacy-status");
  if (privacyStatus) privacyStatus.textContent = "Demo GitHub Pages";
  elements.downloadLarge.textContent = "Descargar directas >500";
  elements.loadCapture.disabled = true;
  setMessage("Modo Pages: puedes pegar HTML/JSON/URLs, auditar dimensiones, mejorar calidad en navegador y descargar enlaces directos. Captura y ZIP con proxy requieren npm start o la version publicada.", true);
} else if (!isLocalServerMode) {
  setMessage("La captura pasa directo de la extensión (0.3 o posterior) a esta pestaña y el ZIP se arma aquí mismo.");
}

if (location.hash === "#captura") {
  history.replaceState(null, "", location.pathname + location.search);
  elements.loadCapture.click();
}

if (!isLocalServerMode && "serviceWorker" in navigator) {
  // En la primera visita también cambia el controlador, pero ahí no hay nada que actualizar.
  if (navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener("controllerchange", () => { elements.appUpdate.hidden = false; });
  }
  elements.appUpdate.addEventListener("click", () => location.reload());
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
