import test from "node:test";
import assert from "node:assert/strict";
import { instagramStoryContext, instagramTrackType, isSignedMetaMediaUrl, mediaIdentity, parseSrcset, preferMediaItem, qualityResultScore } from "../public/media-utils.js";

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
