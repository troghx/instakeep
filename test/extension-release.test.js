import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDir = fileURLToPath(new URL("../", import.meta.url));

test("extension release tooling and browser client are present", () => {
  assert.ok(existsSync(path.join(rootDir, "scripts/build-extension-release.mjs")));
  assert.ok(existsSync(path.join(rootDir, "public/extension-client.js")));
  assert.ok(existsSync(path.join(rootDir, "extension/updater.js")));
});

test("version comparison handles upgrades and equal versions", async () => {
  const moduleUrl = pathToFileURL(path.join(rootDir, "public/extension-client.js"));
  const { compareVersions } = await import(`${moduleUrl.href}?test=${Date.now()}`);

  assert.equal(compareVersions("0.1.3", "0.1.2"), 1);
  assert.equal(compareVersions("0.1.2", "0.1.2"), 0);
  assert.equal(compareVersions("0.1.2", "0.2.0"), -1);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
});

test("release builder emits a versioned ZIP and latest metadata", async () => {
  const moduleUrl = pathToFileURL(path.join(rootDir, "scripts/build-extension-release.mjs"));
  const { buildExtensionRelease } = await import(`${moduleUrl.href}?test=${Date.now()}`);
  const outputDir = mkdtempSync(path.join(os.tmpdir(), "instakeep-release-test-"));
  const release = await buildExtensionRelease({ rootDir, outputDir });
  const latest = JSON.parse(readFileSync(path.join(outputDir, "latest.json"), "utf8"));
  const zip = readFileSync(path.join(outputDir, "instakeep-extension.zip"));

  assert.equal(latest.version, "0.2.0");
  assert.equal(latest.extensionId, release.extensionId);
  assert.match(latest.sha256, /^[a-f0-9]{64}$/);
  assert.equal(latest.size, zip.byteLength);
  assert.equal(zip.subarray(0, 2).toString("binary"), "PK");
  assert.ok(latest.files.includes("manifest.json"));
  assert.ok(latest.files.includes("updater.js"));
});

test("release package is deterministic across builds", async () => {
  const moduleUrl = pathToFileURL(path.join(rootDir, "scripts/build-extension-release.mjs"));
  const { buildExtensionRelease } = await import(`${moduleUrl.href}?deterministic=${Date.now()}`);
  const firstOutput = mkdtempSync(path.join(os.tmpdir(), "instakeep-release-first-"));
  const secondOutput = mkdtempSync(path.join(os.tmpdir(), "instakeep-release-second-"));

  const first = await buildExtensionRelease({ rootDir, outputDir: firstOutput });
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const second = await buildExtensionRelease({ rootDir, outputDir: secondOutput });

  assert.equal(first.sha256, second.sha256);
  assert.deepEqual(
    readFileSync(path.join(firstOutput, "instakeep-extension.zip")),
    readFileSync(path.join(secondOutput, "instakeep-extension.zip")),
  );
});

test("manifest exposes a fixed ID, updater worker and trusted app origins", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "extension/manifest.json"), "utf8"));

  assert.equal(manifest.version, "0.2.0");
  assert.match(manifest.key, /^[A-Za-z0-9+/=]+$/);
  assert.equal(manifest.background?.service_worker, "updater.js");
  assert.ok(manifest.permissions.includes("alarms"));
  assert.deepEqual(manifest.externally_connectable?.matches, [
    "https://instakeep-troghx.netlify.app/*",
    "http://127.0.0.1:5177/*",
    "http://localhost:5177/*",
  ]);
});

test("installers verify the package and register background updates", () => {
  const windows = readFileSync(path.join(rootDir, "scripts/updater/install-windows.ps1"), "utf8");
  const macos = readFileSync(path.join(rootDir, "scripts/updater/install-macos.command"), "utf8");

  assert.match(windows, /Get-FileHash/);
  assert.match(windows, /schtasks\.exe/);
  assert.match(windows, /LOCALAPPDATA/);
  assert.match(windows, /INSTAKEEP_BASE_URL/);
  assert.match(windows, /INSTAKEEP_ROOT/);
  assert.match(windows, /SkipSchedule/);
  assert.match(macos, /shasum -a 256/);
  assert.match(macos, /LaunchAgents/);
  assert.match(macos, /Application Support\/Instakeep/);
  assert.match(macos, /INSTAKEEP_BASE_URL/);
  assert.match(macos, /INSTAKEEP_SKIP_SCHEDULE/);
  assert.match(macos, /manifest_version/);
});

test("app exposes a compact extension update center", () => {
  const html = readFileSync(path.join(rootDir, "public/index.html"), "utf8");
  const css = readFileSync(path.join(rootDir, "public/styles.css"), "utf8");

  assert.match(html, /id="extension-center"/);
  assert.match(html, /id="extension-status"/);
  assert.match(html, /id="extension-installer"/);
  assert.match(html, /id="extension-zip"/);
  assert.match(css, /\.extension-panel\s*\{[^}]*position:\s*absolute/s);
  assert.match(css, /@media \(max-width: 620px\)[\s\S]*?\.extension-panel\s*\{[^}]*position:\s*fixed/s);
});
