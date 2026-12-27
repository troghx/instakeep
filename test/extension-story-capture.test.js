import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

test("extension keeps the largest authenticated Instagram story candidate", async () => {
  const source = readFileSync(new URL("../extension/popup.js", import.meta.url), "utf8");
  const start = source.indexOf("async function collectCurrentPage");
  const end = source.indexOf("\nasync function sendCapture", start);
  assert.ok(start >= 0 && end > start, "collectCurrentPage source was found");

  const context = {
    URL,
    console: { log() {}, groupCollapsed() {}, groupEnd() {} },
    document: {
      body: { innerText: "" },
      documentElement: { outerHTML: "<html></html>" },
      querySelectorAll() { return []; },
    },
    getComputedStyle() { return {}; },
    location: {
      href: "https://www.instagram.com/stories/highlights/123/",
      hostname: "www.instagram.com",
      pathname: "/stories/highlights/123/",
    },
    performance: {
      getEntriesByType() { return []; },
      setResourceTimingBufferSize() {},
    },
    requestAnimationFrame(callback) { callback(); },
    window: { scrollY: 0 },
    async fetch(url) {
      assert.match(String(url), /reels_media/);
      return {
        ok: true,
        async json() {
          return {
            reels: {
              "highlight:123": {
                items: [{
                  id: "story-1",
                  media_type: 2,
                  image_versions2: {
                    candidates: [
                      { url: "https://scontent.cdninstagram.com/story-720.jpg", width: 720, height: 1280 },
                      { url: "https://scontent.cdninstagram.com/story-1080.jpg", width: 1080, height: 1920 },
                    ],
                  },
                  video_versions: [
                    { url: "https://scontent.cdninstagram.com/story-video-720.mp4", width: 720, height: 1280, bitrate: 800_000 },
                  ],
                }],
              },
            },
          };
        },
      };
    },
  };
  context.window = { ...context.window, ...context };
  vm.createContext(context);
  vm.runInContext(`${source.slice(start, end)}\nglobalThis.capture = collectCurrentPage;`, context);

  const result = await context.capture({}, { reelId: "highlight:123", mediaId: "", username: "" });
  assert.equal(result.structuredMedia.length, 1);
  assert.equal(result.structuredMedia[0].url, "https://scontent.cdninstagram.com/story-video-720.mp4");
  assert.equal(result.structuredMedia[0].width, 720);
  assert.equal(result.structuredMedia[0].height, 1280);
  assert.equal(result.structuredMedia[0].coverUrl, "https://scontent.cdninstagram.com/story-1080.jpg");
  assert.equal(result.structuredMedia[0].coverWidth, 1080);
  assert.equal(result.structuredMedia[0].coverHeight, 1920);
});

test("extension resolves profile posts through the paged feed", async () => {
  const source = readFileSync(new URL("../extension/popup.js", import.meta.url), "utf8");
  const start = source.indexOf("async function collectCurrentPage");
  const body = source.slice(start, source.indexOf("\nasync function sendCapture", start));
  const post = (code, extra) => ({
    code,
    user: { pk: "42" },
    image_versions2: { candidates: [
      { url: `https://scontent.cdninstagram.com/${code}-1440.jpg`, width: 1440, height: 1800 },
      { url: `https://scontent.cdninstagram.com/${code}-640.jpg`, width: 640, height: 800 },
    ] },
    ...extra,
  });
  const pages = {
    "/api/v1/feed/user/demo/username/?count=33": { items: [post("AAA"), post("OTRO")], more_available: true, next_max_id: "n1" },
    "/api/v1/feed/user/42/?count=33&max_id=n1": {
      items: [
        post("BBB", { media_type: 2, video_versions: [{ url: "https://scontent.cdninstagram.com/BBB.mp4", width: 720, height: 1280 }] }),
        { ...post("CCC"), carousel_media: [post(undefined), post(undefined, post("CCC2"))] },
      ],
      more_available: true,
      next_max_id: "n2",
    },
  };
  const requests = [];
  const image = (code) => {
    const node = {
      tagName: "IMG", currentSrc: `https://scontent.cdninstagram.com/${code}-640.jpg`, src: "", alt: code,
      naturalWidth: 640, naturalHeight: 800, clientWidth: 300, clientHeight: 300,
      getAttribute: () => null,
      closest: () => ({ getAttribute: () => `/p/${code}/`, href: `/p/${code}/` }),
    };
    return node;
  };
  const context = {
    URL,
    console: { log() {}, groupCollapsed() {}, groupEnd() {} },
    document: {
      body: { innerText: "" },
      documentElement: { outerHTML: "<html></html>" },
      querySelectorAll: (selector) => (selector === "img, video, source" ? ["AAA", "BBB", "CCC"].map(image) : []),
    },
    getComputedStyle: () => ({}),
    location: { href: "https://www.instagram.com/demo/", hostname: "www.instagram.com", pathname: "/demo/" },
    performance: { getEntriesByType: () => [], setResourceTimingBufferSize() {} },
    requestAnimationFrame(callback) { callback(); },
    async fetch(url) {
      requests.push(String(url));
      assert.ok(pages[url], `unexpected request ${url}`);
      return { ok: true, json: async () => pages[url] };
    },
  };
  context.window = { ...context, scrollY: 0 };
  vm.createContext(context);
  vm.runInContext(`${body}\nglobalThis.capture = collectCurrentPage;`, context);

  const { structuredMedia } = await context.capture({}, null);
  assert.equal(requests.length, 2, "stops once every visible post is resolved");
  assert.deepEqual(Array.from(structuredMedia, (item) => [item.shortcode, item.type, item.url.split("/").pop()]), [
    ["AAA", "image", "AAA-1440.jpg"],
    ["BBB", "video", "BBB.mp4"],
    ["CCC", "image", "undefined-1440.jpg"],
    ["CCC", "image", "CCC2-1440.jpg"],
  ]);
});

async function captureFacebook(path, links, pages) {
  const source = readFileSync(new URL("../extension/popup.js", import.meta.url), "utf8");
  const start = source.indexOf("async function collectCurrentPage");
  const body = source.slice(start, source.indexOf("\nasync function sendCapture", start));
  const anchors = links.map((link) => ({
    href: `https://www.facebook.com${link}`,
    querySelector: () => ({ src: `https://scontent.fbcdn.net/${link.match(/\d+/)[0]}_n.jpg?stp=s414x414`, alt: "" }),
  }));
  const context = {
    URL, TextDecoder,
    console: { log() {}, groupCollapsed() {}, groupEnd() {} },
    document: {
      title: "",
      body: { innerText: "" },
      documentElement: { outerHTML: "<html></html>" },
      querySelectorAll: (selector) => (selector.startsWith('a[href*="fbid="]') ? anchors : []),
    },
    getComputedStyle: () => ({}),
    location: { href: `https://www.facebook.com${path}`, hostname: "www.facebook.com", pathname: path },
    performance: {
      getEntriesByType: () => [{ name: "https://video.fbcdn.net/pedazo.mp4?bytestart=0" }],
      setResourceTimingBufferSize() {},
    },
    requestAnimationFrame(callback) { callback(); },
    async fetch(url) {
      const page = pages[new URL(url).href.match(/\d{3,}/)[0]];
      return page ? new Response(page) : new Response("", { status: 404 });
    },
  };
  context.window = { ...context, scrollY: 0 };
  vm.createContext(context);
  vm.runInContext(`${body}\nglobalThis.capture = collectCurrentPage;`, context);
  return context.capture({}, null);
}

test("extension opens each Facebook photo to get its original", async () => {
  const page = (id) => `<script>{"other":{"image":{"uri":"https:\\/\\/x\\/no.jpg","width":9,"height":9}},"currMedia":{"id":"${id}","image":{"uri":"https:\\/\\/scontent.fbcdn.net\\/${id}_n.jpg?oh=1\\u0026oe=2","width":1200,"height":1600}}}</script>`;
  const links = ["111", "222", "333", "111"].map((id) => `/photo.php?fbid=${id}&set=x`);
  const result = await captureFacebook("/demo/photos_by", links, { 111: page("111"), 333: page("333") });
  assert.deepEqual(Array.from(result.structuredMedia, (item) => [item.shortcode, item.url, item.width, item.height]), [
    ["111", "https://scontent.fbcdn.net/111_n.jpg?oh=1&oe=2", 1200, 1600],
    ["333", "https://scontent.fbcdn.net/333_n.jpg?oh=1&oe=2", 1200, 1600],
  ]);
  assert.equal(result.missingOriginals, 1);
});

test("extension resolves Facebook videos and ignores suggested ones", async () => {
  const video = (id, files) => ({
    id,
    preferred_thumbnail: { image: { uri: `https://scontent.fbcdn.net/${id}-cover.jpg` } },
    videoDeliveryResponseFragment: { videoDeliveryResponseResult: {
      progressive_urls: files.map((quality) => ({ progressive_url: `https://video.fbcdn.net/${id}-${quality}.mp4`, metadata: { quality } })),
    } },
  });
  const page = (...videos) => `<script type="application/json" data-sjs>${JSON.stringify({ a: videos.map((media) => ({ media })) })}</script>`;
  const pages = {
    1000001: page(video("9999999", ["HD"]), video("1000001", ["SD", "HD"])),
    1000002: page(video("1000002", ["SD"])),
    1000003: page(video("9999999", ["HD"])),
  };
  const links = ["/reel/1000001/?s=x", "/demo/videos/1000002/", "/watch/?v=1000003", "/watch/1000004/"];
  const grid = await captureFacebook("/demo/reels/", links, pages);
  assert.deepEqual(Array.from(grid.structuredMedia, (item) => [item.type, item.url.split("/").pop()]), [
    ["video", "1000001-HD.mp4"],
    ["video", "1000002-SD.mp4"],
  ]);
  assert.equal(grid.missingOriginals, 1);
  assert.equal(grid.resources.length, 0, "loose player fragments are left out");

  const open = await captureFacebook("/reel/1000001/", ["/reel/1000002/"], pages);
  assert.deepEqual(Array.from(open.structuredMedia, (item) => item.shortcode), ["1000001"]);
  assert.equal(open.structuredMedia[0].coverUrl, "https://scontent.fbcdn.net/1000001-cover.jpg");
});

test("extension asks for the open Instagram story by id and leaves the feed behind it out", async () => {
  const source = readFileSync(new URL("../extension/popup.js", import.meta.url), "utf8");
  const start = source.indexOf("async function collectCurrentPage");
  const body = source.slice(start, source.indexOf("\nasync function sendCapture", start));
  const feedPost = {
    href: "https://www.instagram.com/p/FEED/", getAttribute: () => "/p/FEED/", innerText: "Carrusel",
    querySelector: () => null, querySelectorAll: () => [],
  };
  const image = (name) => ({ candidates: [{ url: `https://scontent.cdninstagram.com/${name}.jpg`, width: 640, height: 1136 }] });
  const requests = [];
  const context = {
    URL,
    console: { log() {}, groupCollapsed() {}, groupEnd() {} },
    document: {
      body: { innerText: "" },
      documentElement: { outerHTML: "<html></html>" },
      querySelectorAll: (selector) => (selector.startsWith('a[href*="/p/"]') ? [feedPost] : []),
    },
    getComputedStyle: () => ({}),
    location: { href: "https://www.instagram.com/stories/demo/77/", hostname: "www.instagram.com", pathname: "/stories/demo/77/" },
    performance: { getEntriesByType: () => [], setResourceTimingBufferSize() {} },
    requestAnimationFrame(callback) { callback(); },
    async fetch(url) {
      requests.push(url);
      return { ok: true, json: async () => ({ items: [{
        pk: "77", media_type: 2, image_versions2: image("portada"),
        video_versions: [{ url: "https://scontent.cdninstagram.com/historia.mp4", width: 720, height: 1280 }],
        story_music: { image_versions2: image("disco") },
      }] }) };
    },
  };
  context.window = { ...context, scrollY: 0 };
  vm.createContext(context);
  vm.runInContext(`${body}\nglobalThis.capture = collectCurrentPage;`, context);

  const { structuredMedia } = await context.capture({}, { reelId: "", mediaId: "77", username: "demo" });
  assert.deepEqual(requests, ["/api/v1/media/77/info/"]);
  assert.deepEqual(Array.from(structuredMedia, (item) => item.url.split("/").pop()), ["historia.mp4"]);
});
