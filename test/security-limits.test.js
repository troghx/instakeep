import test from "node:test";
import assert from "node:assert/strict";

const security = await import("../shared/security.mjs");

test("redirects to private addresses are rejected before the second fetch", async () => {
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    return new Response(null, {
      status: 302,
      headers: { location: "https://private.example/media.mp4" },
    });
  };
  const lookupImpl = async (hostname) => [{
    address: hostname === "private.example" ? "127.0.0.1" : "93.184.216.34",
    family: 4,
  }];

  await assert.rejects(
    security.safeFetchPublicHttps(
      new URL("https://public.example/start"),
      {},
      { fetchImpl, lookupImpl, maxRedirects: 5, timeoutMs: 1000 },
    ),
    /private or local network address/,
  );
  assert.deepEqual(fetched, ["https://public.example/start"]);
});

test("redirect count is bounded", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const current = new URL(url);
    return new Response(null, {
      status: 302,
      headers: { location: `https://public.example/hop-${calls}-${current.pathname.length}` },
    });
  };
  const lookupImpl = async () => [{ address: "93.184.216.34", family: 4 }];

  await assert.rejects(
    security.safeFetchPublicHttps(
      new URL("https://public.example/start"),
      {},
      { fetchImpl, lookupImpl, maxRedirects: 2, timeoutMs: 1000 },
    ),
    /Too many redirects/,
  );
  assert.equal(calls, 3);
});

test("capture schema accepts a normal Instagram capture", () => {
  const body = JSON.stringify({
    url: "https://www.instagram.com/p/ABC123/",
    title: "Instagram",
    html: "<main></main>",
    text: "post",
    resources: ["https://scontent.cdninstagram.com/photo.jpg"],
    performanceResources: [{ url: "https://scontent.cdninstagram.com/photo.jpg", duration: 12 }],
    elements: ["https://scontent.cdninstagram.com/photo.jpg"],
    mediaElements: [{ url: "https://scontent.cdninstagram.com/photo.jpg", width: 1080, height: 1350 }],
    structuredMedia: [{ url: "https://scontent.cdninstagram.com/video.mp4", type: "video" }],
    captureMode: "visible",
    snapshots: 1,
    scrollSteps: 0,
  });

  const result = security.validateCapturePayload(
    { url: "https://www.instagram.com/p/ABC123/", title: "Instagram", body },
    { maxBodyBytes: 1024 * 1024 },
  );

  assert.equal(result.sourceUrl.hostname, "www.instagram.com");
  assert.equal(result.parsedBody.mediaElements.length, 1);
});

test("capture rejects oversized bodies and hostile array shapes", () => {
  assert.throws(
    () => security.validateCapturePayload(
      { url: "https://www.instagram.com/", title: "Instagram", body: JSON.stringify({ text: "x".repeat(2048) }) },
      { maxBodyBytes: 512 },
    ),
    /Capture body is too large/,
  );

  assert.throws(
    () => security.validateCapturePayload(
      { url: "https://www.instagram.com/", title: "Instagram", body: JSON.stringify({ resources: [{ url: "not-a-string" }] }) },
      { maxBodyBytes: 4096 },
    ),
    /resources must contain strings/,
  );
});

test("HLS and ZIP budgets reject excessive segments, items, bytes, and time", () => {
  assert.throws(
    () => security.assertHlsSegmentCount(security.RESOURCE_BUDGETS.hlsMaxSegments + 1),
    /too many segments/,
  );
  assert.throws(
    () => security.validateZipPayload({
      items: Array.from({ length: security.RESOURCE_BUDGETS.zipMaxItems + 1 }, () => ({
        url: "https://scontent.cdninstagram.com/photo.jpg",
      })),
    }),
    /Too many ZIP items/,
  );

  const byteBudget = security.createTransferBudget({ maxBytes: 10, maxTimeMs: 1000, label: "test" }, 100);
  security.consumeTransferBudget(byteBudget, 10, 100);
  assert.throws(() => security.consumeTransferBudget(byteBudget, 1, 100), /byte budget/);

  const timeBudget = security.createTransferBudget({ maxBytes: 10, maxTimeMs: 5, label: "test" }, 100);
  assert.throws(() => security.consumeTransferBudget(timeBudget, 0, 106), /time budget/);
});
