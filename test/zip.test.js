import assert from "node:assert/strict";
import test from "node:test";
import AdmZip from "adm-zip";
import { joinParts, zipDownloads } from "../public/zip.js";

const files = ["a.jpg", "a.jpg", "roto.jpg", "ñ.mp4"].map((filename, index) => ({ filename, url: `https://cdn.test/${index}` }));
const fetchBlob = async (file) => {
  if (file.filename === "roto.jpg") throw new Error("HTTP 403");
  return { blob: new Blob([file.url.repeat(50)]) };
};

async function run(options) {
  const parts = [];
  const result = await zipDownloads(files, { fetchBlob, onPart: (blob) => parts.push(blob), ...options });
  const zips = await Promise.all(parts.map(async (blob) => new AdmZip(Buffer.from(await blob.arrayBuffer()))));
  return { result, zips };
}

test("browser ZIP keeps every file, renames repeats and reports failures", async () => {
  const { result, zips } = await run({ concurrency: 1 });
  assert.equal(result.downloaded, 3);
  assert.equal(zips.length, 1);
  assert.deepEqual(zips[0].getEntries().map((entry) => entry.entryName), ["a.jpg", "a-2.jpg", "ñ.mp4", "descargas-fallidas.txt"]);
  assert.equal(zips[0].readAsText("a-2.jpg"), "https://cdn.test/1".repeat(50));
  assert.match(zips[0].readAsText("descargas-fallidas.txt"), /roto\.jpg\tHTTP 403/);
});

test("browser ZIP splits into parts above the memory budget", async () => {
  const { result, zips } = await run({ maxBytes: 1000 });
  assert.equal(result.parts, zips.length);
  assert.ok(zips.length > 1);
  assert.equal(zips.flatMap((zip) => zip.getEntries()).length, 4);
});

test("HLS parts join in order and a missing one fails the whole video", async () => {
  const slowFirst = async (part) => {
    await new Promise((resolve) => setTimeout(resolve, part === "a" ? 20 : 0));
    if (part === "x") throw new Error("HTTP 502");
    return new Blob([part]);
  };
  assert.equal(await (await joinParts(["a", "b", "c"], slowFirst, "video/mp2t")).text(), "abc");
  await assert.rejects(joinParts(["a", "x"], slowFirst, "video/mp2t"), /HTTP 502/);
});
