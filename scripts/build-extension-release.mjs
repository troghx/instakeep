import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

const currentFile = fileURLToPath(import.meta.url);
const defaultRootDir = path.resolve(path.dirname(currentFile), "..");
const deterministicZipTime = new Date("2000-01-01T00:00:00.000Z");

async function listFiles(directory, baseDirectory = directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFiles(absolute, baseDirectory));
    } else if (entry.isFile()) {
      files.push(path.relative(baseDirectory, absolute).split(path.sep).join("/"));
    }
  }
  return files;
}

export function extensionIdFromKey(key) {
  const digest = createHash("sha256").update(Buffer.from(String(key || ""), "base64")).digest();
  return [...digest.subarray(0, 16)]
    .flatMap((byte) => [byte >> 4, byte & 15])
    .map((nibble) => String.fromCharCode(97 + nibble))
    .join("");
}

export async function buildExtensionRelease({ rootDir = defaultRootDir, outputDir = path.join(rootDir, "public/extension") } = {}) {
  const extensionDir = path.join(rootDir, "extension");
  const manifest = JSON.parse(await readFile(path.join(extensionDir, "manifest.json"), "utf8"));
  const diskRelease = JSON.parse(await readFile(path.join(extensionDir, "release.json"), "utf8"));
  if (diskRelease.version !== manifest.version) {
    throw new Error(`extension/release.json (${diskRelease.version}) must match manifest version (${manifest.version})`);
  }

  const files = await listFiles(extensionDir);
  const zip = new AdmZip();
  for (const relativePath of files) {
    zip.addFile(relativePath, await readFile(path.join(extensionDir, relativePath)));
    zip.getEntry(relativePath).header.time = deterministicZipTime;
  }

  await mkdir(outputDir, { recursive: true });
  const zipPath = path.join(outputDir, "instakeep-extension.zip");
  const zipBuffer = zip.toBuffer();
  await writeFile(zipPath, zipBuffer);

  const extensionId = extensionIdFromKey(manifest.key);
  const latest = {
    schemaVersion: 1,
    name: "Instakeep Companion",
    version: manifest.version,
    extensionId,
    sha256: createHash("sha256").update(zipBuffer).digest("hex"),
    size: zipBuffer.byteLength,
    files,
    downloadUrl: "/extension/instakeep-extension.zip",
    installers: {
      windows: "/extension/install-windows.ps1",
      macos: "/extension/install-macos.command",
    },
  };
  await writeFile(path.join(outputDir, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);

  await copyFile(path.join(rootDir, "scripts/updater/install-windows.ps1"), path.join(outputDir, "install-windows.ps1"));
  await copyFile(path.join(rootDir, "scripts/updater/install-macos.command"), path.join(outputDir, "install-macos.command"));
  return latest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const release = await buildExtensionRelease();
  console.log(`Instakeep extension ${release.version} -> public/extension (${release.extensionId})`);
}
