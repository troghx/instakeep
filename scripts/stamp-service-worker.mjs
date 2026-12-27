import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));

export async function stampedServiceWorker() {
  const source = await readFile(path.join(publicDir, "sw.js"), "utf8");
  const assets = JSON.parse(source.match(/const ASSETS = (\[.*?\]);/)[1]);
  const hash = createHash("sha256");
  for (const asset of assets) hash.update(await readFile(path.join(publicDir, asset === "./" ? "index.html" : asset)));
  return source.replace(/const VERSION = ".*?";/, `const VERSION = "${hash.digest("hex").slice(0, 12)}";`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // La versión de la página (package.json) es aparte de la de la extensión; va antes que el hash: index.html es parte de él.
  const { version } = JSON.parse(await readFile(path.join(publicDir, "../package.json"), "utf8"));
  const indexPath = path.join(publicDir, "index.html");
  const index = await readFile(indexPath, "utf8");
  await writeFile(indexPath, index.replace(/(class="brand-version">)[^<]*/, `$1v${version}`));
  await writeFile(path.join(publicDir, "sw.js"), await stampedServiceWorker());
}
