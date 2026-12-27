import test from "node:test";
import assert from "node:assert/strict";
import { instagramStoryContext, instagramTrackType, isSignedMetaMediaUrl, linkExpiry, mediaIdentity, parseSrcset, preferMediaItem, qualityResultScore } from "../public/media-utils.js";

test("parseSrcset keeps width descriptors", () => {
  assert.deepEqual(parseSrcset("a.jpg 640w, b.jpg 1440w"), [
    { src: "a.jpg", width: 640, density: 0 }, { src: "b.jpg", width: 1440, density: 0 },
  ]);
});

test("Instagram story URLs resolve to authenticated reel requests", () => {
  assert.deepEqual(instagramStoryContext("https://www.instagram.com/stories/highlights/17891034170802334/"), {
    reelId: "highlight:17891034170802334",
    mediaId: "",
    username: "",
  });
  assert.deepEqual(instagramStoryContext("https://www.instagram.com/stories/example.user/1234567890/"), {
    reelId: "",
    mediaId: "1234567890",
    username: "example.user",
  });
  assert.equal(instagramStoryContext("https://example.com/stories/user/123/"), null);
});
test("Instagram variants share an identity", () => {
  assert.equal(mediaIdentity("https://a.fbcdn.net/x?ig_cache_key=ABC&stp=s640"), mediaIdentity("https://b.fbcdn.net/y?stp=s1440&ig_cache_key=ABC"));
});
test("signed Meta CDN URLs are detected before mutating preview parameters", () => {
  assert.equal(isSignedMetaMediaUrl("https://scontent.cdninstagram.com/image.jpg?stp=p750x750&oh=signed-value&oe=123"), true);
  assert.equal(isSignedMetaMediaUrl("https://video.fbcdn.net/video.mp4?oh=signed-value"), true);
  assert.equal(isSignedMetaMediaUrl("https://scontent.cdninstagram.com/image.jpg?stp=p750x750"), false);
  assert.equal(isSignedMetaMediaUrl("https://example.com/image.jpg?oh=unrelated"), false);
});
test("Instagram video encodes share an identity by asset metadata", () => {
  const metadata = Buffer.from(JSON.stringify({ xpv_asset_id: 123456, vencode_tag: "variant-a" })).toString("base64");
  const otherMetadata = Buffer.from(JSON.stringify({ xpv_asset_id: 123456, vencode_tag: "variant-b" })).toString("base64");
  assert.equal(mediaIdentity(`https://video.fbcdn.net/a.mp4?efg=${encodeURIComponent(metadata)}`), mediaIdentity(`https://video.fbcdn.net/b.mp4?efg=${encodeURIComponent(otherMetadata)}`));
});
test("Instagram audio encodes are identified from metadata", () => {
  const metadata = Buffer.from(JSON.stringify({ xpv_asset_id: 123456, vencode_tag: "dash_ln_heaac_vbr3_audio" })).toString("base64");
  assert.equal(instagramTrackType(`https://video.fbcdn.net/audio.mp4?efg=${encodeURIComponent(metadata)}`), "audio");
});
test("larger media wins", () => assert.equal(preferMediaItem({ width: 640, height: 640 }, { width: 1440, height: 1440 }).width, 1440));
test("resolution outranks byte size", () => {
  const small = { probe: { width: 640, height: 640, contentLength: 20_000_000 }, candidate: {}, index: 0 };
  const large = { probe: { width: 1440, height: 1440, contentLength: 1_000_000 }, candidate: {}, index: 1 };
  assert.ok(qualityResultScore(large) > qualityResultScore(small));
});
test("Meta photo sizes share an identity and the untouched original wins", () => {
  const photo = (stp) => `https://scontent.cdninstagram.com/v/t51/1_2_3_n.jpg?stp=${stp}&oh=x`;
  const grid = { url: photo("dst-jpg_e35_s640x640_tt6"), width: 360, height: 640 };
  const original = { url: photo("dst-jpg_e35_tt6"), width: 0, height: 0 };
  const crop = { url: photo("c0.280.720.720a_dst-jpg_e35"), width: 0, height: 0 };
  assert.equal(mediaIdentity(grid.url), mediaIdentity(original.url));
  assert.notEqual(mediaIdentity(grid.url), mediaIdentity(grid.url.replace("1_2_3", "1_2_4")));
  assert.equal(preferMediaItem(grid, original), original);
  assert.equal(preferMediaItem(original, grid), original);
  assert.equal(preferMediaItem(grid, crop), grid);
});

test("link expiry reads the signed Meta date only", () => {
  assert.equal(linkExpiry("https://scontent.cdninstagram.com/v/a.mp4?oe=65920080"), 0x65920080 * 1000);
  assert.equal(linkExpiry("https://scontent.cdninstagram.com/v/a.mp4"), 0);
  assert.equal(linkExpiry("https://example.com/a.mp4?oe=65920080"), 0);
  assert.equal(linkExpiry("no es una url"), 0);
});
