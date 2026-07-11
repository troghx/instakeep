import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleCaptureRequest, isCaptureAuthorized } from "../netlify/functions/_shared/media.mjs";

test("capture endpoint fails closed when no access key is supplied", { concurrency: false }, async () => {
  const previous = process.env.CAPTURE_ACCESS_KEY;
  delete process.env.CAPTURE_ACCESS_KEY;
  try {
    const response = await handleCaptureRequest(new Request("https://example.test/api/capture"));
    assert.equal(response.status, 401);
  } finally {
    if (previous === undefined) delete process.env.CAPTURE_ACCESS_KEY;
    else process.env.CAPTURE_ACCESS_KEY = previous;
  }
});

test("capture authorization accepts a matching raw key or SHA-256 hash", () => {
  const request = new Request("https://example.test/api/capture", { headers: { "x-instakeep-key": "test-secret" } });
  const hash = createHash("sha256").update("test-secret").digest("hex");
  assert.equal(isCaptureAuthorized(request, "test-secret", ""), true);
  assert.equal(isCaptureAuthorized(request, "", hash), true);
  assert.equal(isCaptureAuthorized(request, "", createHash("sha256").update("other").digest("hex")), false);
});

test("capture endpoint rejects a missing or incorrect key", { concurrency: false }, async () => {
  const previous = process.env.CAPTURE_ACCESS_KEY;
  process.env.CAPTURE_ACCESS_KEY = "expected-secret";
  try {
    for (const supplied of ["", "wrong-secret"]) {
      const headers = supplied ? { "x-instakeep-key": supplied } : {};
      const response = await handleCaptureRequest(new Request("https://example.test/api/capture", { headers }));
      assert.equal(response.status, 401);
    }
  } finally {
    if (previous === undefined) delete process.env.CAPTURE_ACCESS_KEY;
    else process.env.CAPTURE_ACCESS_KEY = previous;
  }
});

test("capture preflight remains available without a secret", async () => {
  const response = await handleCaptureRequest(new Request("https://example.test/api/capture", { method: "OPTIONS" }));
  assert.equal(response.status, 204);
  assert.match(response.headers.get("access-control-allow-headers") || "", /x-instakeep-key/);
});
