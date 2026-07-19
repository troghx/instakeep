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
