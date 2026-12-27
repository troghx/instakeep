import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("extension popup does not import files outside the unpacked extension folder", () => {
  const extensionDir = fileURLToPath(new URL("../extension/", import.meta.url));
  const popupPath = path.join(extensionDir, "popup.js");
  const source = readFileSync(popupPath, "utf8");
  const importSpecifiers = [...source.matchAll(/\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1]);

  for (const specifier of importSpecifiers.filter((value) => value.startsWith("."))) {
    const resolved = path.resolve(extensionDir, specifier);
    assert.ok(
      resolved.startsWith(extensionDir),
      `popup import escapes extension package: ${specifier}`,
    );
    assert.ok(existsSync(resolved), `popup import is missing from extension package: ${specifier}`);
  }
});

test("extension popup boots and restores its destination URL", async () => {
  const listeners = new Map();
  const nodes = {
    "#status": { textContent: "" },
    "#capture": { disabled: false, addEventListener(type, listener) { listeners.set(`capture:${type}`, listener); } },
    "#deep-capture": { disabled: false, addEventListener(type, listener) { listeners.set(`deep:${type}`, listener); } },
    "#app-url": { value: "", addEventListener(type, listener) { listeners.set(`url:${type}`, listener); } },
    "#open-app": { href: "" },
  };
  const previousDocument = globalThis.document;
  const previousChrome = globalThis.chrome;
  const previousFetch = globalThis.fetch;
  let stored = {};

  globalThis.document = { querySelector(selector) { return nodes[selector] || null; } };
  globalThis.chrome = {
    storage: {
      local: {
        async get(defaults) { return defaults; },
        async set(values) { stored = { ...stored, ...values }; },
      },
    },
    tabs: {
      async query() { return [{ id: 7, url: "https://example.com/post" }]; },
    },
    scripting: {
      async executeScript() {
        return [{ result: {
          url: "https://example.com/post",
          title: "Post",
          resources: [],
          performanceResources: [],
          elements: [],
          mediaElements: [],
          structuredMedia: [],
          mediaElementCount: 0,
          structuredMediaCount: 0,
          resourceUrlCount: 0,
          elementUrlCount: 0,
          performanceResourceCount: 0,
          snapshots: 1,
        } }];
      },
    },
  };
  globalThis.fetch = async (url) => assert.fail(`the published app must not receive uploads: ${url}`);

  try {
    await import(`../extension/popup.js?boot-test=${Date.now()}`);
    await Promise.resolve();
    assert.equal(nodes["#app-url"].value, "https://instakeep.troghx.workers.dev");
    assert.equal(nodes["#open-app"].href, "https://instakeep.troghx.workers.dev");
    assert.equal(typeof listeners.get("capture:click"), "function");
    assert.equal(typeof listeners.get("deep:click"), "function");
    listeners.get("capture:click")();
    for (let attempt = 0; attempt < 10 && !nodes["#status"].textContent.startsWith("Captura lista"); attempt += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(stored.capture.ok, true);
    assert.equal(JSON.parse(stored.capture.body).url, "https://example.com/post");
    assert.equal(nodes["#open-app"].href, "https://instakeep.troghx.workers.dev/#captura");
    assert.match(nodes["#status"].textContent, /^Captura lista/);
    assert.equal(nodes["#capture"].disabled, false);
    assert.equal(nodes["#deep-capture"].disabled, false);
  } finally {
    globalThis.document = previousDocument;
    globalThis.chrome = previousChrome;
    globalThis.fetch = previousFetch;
  }
});
