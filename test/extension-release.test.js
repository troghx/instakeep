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
  assert.ok(existsSync(path.join(rootDir, "extension/background.js")));
  assert.equal(existsSync(path.join(rootDir, "extension/updater.js")), false);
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

  assert.equal(latest.version, "0.3.5");
  assert.equal(latest.extensionId, release.extensionId);
  assert.match(latest.sha256, /^[a-f0-9]{64}$/);
  assert.equal(latest.size, zip.byteLength);
  assert.equal(zip.subarray(0, 2).toString("binary"), "PK");
  assert.ok(latest.files.includes("manifest.json"));
  assert.ok(latest.files.includes("background.js"));
  assert.equal(latest.files.includes("updater.js"), false);
});

test("app talks to the released extension and serves the stamped assets", async () => {
  const { EXTENSION_ID } = await import(pathToFileURL(path.join(rootDir, "public/extension-client.js")).href);
  const { stampedServiceWorker } = await import(pathToFileURL(path.join(rootDir, "scripts/stamp-service-worker.mjs")).href);
  const latest = JSON.parse(readFileSync(path.join(rootDir, "public/extension/latest.json"), "utf8"));
  assert.equal(EXTENSION_ID, latest.extensionId);
  const { version } = JSON.parse(readFileSync(path.join(rootDir, "package.json"), "utf8"));
  assert.ok(readFileSync(path.join(rootDir, "public/index.html"), "utf8").includes(`class="brand-version">v${version}<`), "run npm run build");
  assert.equal(readFileSync(path.join(rootDir, "public/sw.js"), "utf8"), await stampedServiceWorker(), "run npm run build");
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

test("manifest exposes a fixed ID, reload worker and trusted app origins", () => {
  const manifest = JSON.parse(readFileSync(path.join(rootDir, "extension/manifest.json"), "utf8"));

  assert.equal(manifest.version, "0.3.5");
  assert.match(manifest.key, /^[A-Za-z0-9+/=]+$/);
  assert.equal(manifest.background?.service_worker, "background.js");
  assert.equal(manifest.permissions.includes("alarms"), false);
  assert.deepEqual(manifest.externally_connectable?.matches, [
    "https://instakeep.troghx.workers.dev/*",
    "http://127.0.0.1:5177/*",
    "http://localhost:5177/*",
  ]);
  const background = readFileSync(path.join(rootDir, "extension/background.js"), "utf8");
  assert.doesNotMatch(background, /chrome\.alarms/);
});

test("installers verify one-shot updates and remove legacy schedulers", () => {
  const windows = readFileSync(path.join(rootDir, "scripts/updater/install-windows.ps1"), "utf8");
  const macos = readFileSync(path.join(rootDir, "scripts/updater/install-macos.command"), "utf8");

  assert.match(windows, /Get-FileHash/);
  assert.match(windows, /schtasks\.exe \/Delete/);
  assert.doesNotMatch(windows, /schtasks\.exe \/Create/);
  assert.match(windows, /LOCALAPPDATA/);
  assert.match(windows, /INSTAKEEP_BASE_URL/);
  assert.match(windows, /INSTAKEEP_ROOT/);
  assert.match(macos, /shasum -a 256/);
  assert.match(macos, /LaunchAgents/);
  assert.match(macos, /Application Support\/Instakeep/);
  assert.match(macos, /INSTAKEEP_BASE_URL/);
  assert.doesNotMatch(macos, /StartInterval/);
  assert.match(macos, /manifest_version/);
});

test("app exposes a compact extension update center", () => {
  const html = readFileSync(path.join(rootDir, "public/index.html"), "utf8");
  const css = readFileSync(path.join(rootDir, "public/styles.css"), "utf8");

  assert.match(html, /id="extension-center"/);
  assert.match(html, /id="extension-status"/);
  assert.match(html, /id="extension-installer"/);
  assert.match(html, /id="extension-zip"/);
  assert.match(html, />Actualizar extensión</);
  assert.match(html, /no deja tareas en segundo plano/i);
  assert.match(css, /\.extension-panel\s*\{[^}]*position:\s*absolute/s);
  assert.match(css, /@media \(max-width: 620px\)[\s\S]*?\.extension-panel\s*\{[^}]*position:\s*fixed/s);
});
