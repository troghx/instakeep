const crcTable = new Uint32Array(256).map((_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Cada campo es [bytes, valor], en little-endian como pide el formato ZIP.
function record(fields) {
  const view = new DataView(new ArrayBuffer(fields.reduce((total, [size]) => total + size, 0)));
  let offset = 0;
  fields.forEach(([size, value]) => {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += size;
  });
  return view.buffer;
}

function uniqueName(name, used) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  for (let copy = 2; used.has(candidate.toLowerCase()); copy += 1) candidate = `${stem}-${copy}${extension}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

function createZip() {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const directory = [];
  const used = new Set();
  let offset = 0;
  let directorySize = 0;

  return {
    get size() { return offset; },
    async add(filename, blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = new TextEncoder().encode(uniqueName(filename, used));
      // Versión 2.0, nombres UTF-8, sin compresión: las fotos y videos ya vienen comprimidos.
      const shared = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, date], [4, crc32(bytes)], [4, bytes.length], [4, bytes.length], [2, name.length], [2, 0]];
      parts.push(record([[4, 0x04034b50], ...shared]), name, blob);
      directory.push(record([[4, 0x02014b50], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), name);
      offset += 30 + name.length + bytes.length;
      directorySize += 46 + name.length;
    },
    finish() {
      const count = directory.length / 2;
      const end = record([[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, directorySize], [4, offset], [2, 0]]);
      return new Blob([...parts, ...directory, end], { type: "application/zip" });
    },
  };
}

// Une segmentos HLS en orden; si falta uno, falla completo para no entregar un video cortado.
export async function joinParts(urls, fetchPart, type, concurrency = 6) {
  const blobs = new Array(urls.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    while (next < urls.length) {
      const index = next;
      next += 1;
      blobs[index] = await fetchPart(urls[index]);
    }
  }));
  return new Blob(blobs, { type });
}

// Baja en paralelo y entrega un ZIP; si pasa de maxBytes, sigue en otra parte para no agotar la memoria.
export async function zipDownloads(files, { fetchBlob, onPart, onProgress = () => {}, concurrency = 6, maxBytes = 1024 ** 3 }) {
  const failures = [];
  let zip = createZip();
  let next = 0;
  let done = 0;
  let part = 0;
  let writing = Promise.resolve();

  const flush = () => {
    part += 1;
    onPart(zip.finish(), part);
    zip = createZip();
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (next < files.length) {
      const file = files[next];
      next += 1;
      try {
        const { blob, filename = file.filename } = await fetchBlob(file);
        writing = writing.then(async () => {
          if (zip.size > 0 && zip.size + blob.size > maxBytes) flush();
          await zip.add(filename, blob);
        });
        await writing;
      } catch (error) {
        failures.push(`${file.filename}\t${error.message}\t${file.url}`);
      }
      done += 1;
      onProgress(done, files.length);
    }
  }));

  if (failures.length === files.length) return { downloaded: 0, failures, parts: 0 };
  if (failures.length > 0) await zip.add("descargas-fallidas.txt", new Blob([`${failures.join("\n")}\n`]));
  flush();
  return { downloaded: files.length - failures.length, failures, parts: part };
}
