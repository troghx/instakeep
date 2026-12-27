// Une la imagen y el sonido que Instagram entrega por separado (MP4 fragmentado) en un MP4 normal, sin recomprimir.
// Ante cualquier cosa inesperada lanza un error: quien llama baja entonces el archivo de siempre.

const MOVIE_TIMESCALE = 1000;
const NON_SYNC_SAMPLE = 0x10000;

function boxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const list = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error("MP4 cortado");
    let size = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    }
    if (size < header || offset + size > bytes.length) throw new Error("MP4 cortado");
    list.push({ type, start: offset, bytes: bytes.subarray(offset, offset + size), body: bytes.subarray(offset + header, offset + size) });
    offset += size;
  }
  return list;
}

function child(bytes, ...path) {
  return path.reduce((body, type) => {
    const found = boxes(body).find((box) => box.type === type);
    if (!found) throw new Error(`MP4 sin ${type}`);
    return found.body;
  }, bytes);
}

// Lee números de 32 bits en orden; el primero de cada caja trae versión y banderas.
function reader(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  return {
    u32: () => { offset += 4; return view.getUint32(offset - 4); },
    i32: () => { offset += 4; return view.getInt32(offset - 4); },
    u64: () => { offset += 8; return Number(view.getBigUint64(offset - 8)); },
  };
}

function box(type, ...parts) {
  const size = parts.reduce((total, part) => total + part.length, 8);
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(0, size);
  bytes.set([...type].map((char) => char.charCodeAt(0)), 4);
  let offset = 8;
  parts.forEach((part) => {
    bytes.set(part, offset);
    offset += part.length;
  });
  return bytes;
}

function u32s(values) {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setUint32(index * 4, value));
  return bytes;
}

// Copia una caja de versión 0 cambiando los campos indicados por posición.
function patched(body, fields) {
  if (body[0] !== 0) throw new Error("Versión de MP4 no soportada");
  const copy = body.slice();
  const view = new DataView(copy.buffer);
  Object.entries(fields).forEach(([offset, value]) => view.setUint32(Number(offset), value));
  return copy;
}

// Agrupa valores repetidos seguidos como [cantidad, valor].
function runs(values) {
  const list = [];
  values.forEach((value) => {
    const last = list.at(-1);
    if (last?.[1] === value) last[0] += 1;
    else list.push([1, value]);
  });
  return list;
}

function readTrack(file) {
  const top = boxes(file);
  const moov = child(file, "moov");
  if (boxes(moov).filter((entry) => entry.type === "trak").length !== 1) throw new Error("Se esperaba una sola pista");
  const trak = child(moov, "trak");
  const mdhd = child(trak, "mdia", "mdhd");
  const trex = reader(child(moov, "mvex", "trex"));
  trex.u32(); trex.u32(); trex.u32();
  const defaults = { duration: trex.u32(), size: trex.u32(), flags: trex.u32() };
  const samples = [];
  const chunks = [];
  let duration = 0;

  top.filter((entry) => entry.type === "moof").forEach((moof) => {
    const trafs = boxes(moof.body).filter((entry) => entry.type === "traf");
    if (trafs.length !== 1) throw new Error("Fragmento con varias pistas");
    const parts = boxes(trafs[0].body);

    const tfhd = reader(parts.find((entry) => entry.type === "tfhd").body);
    const tfhdFlags = tfhd.u32() & 0xffffff;
    tfhd.u32();
    if (tfhdFlags & 0x1) throw new Error("Fragmento con posición absoluta");
    if (tfhdFlags & 0x2 && tfhd.u32() !== 1) throw new Error("Varios formatos en una pista");
    const base = {
      duration: tfhdFlags & 0x8 ? tfhd.u32() : defaults.duration,
      size: tfhdFlags & 0x10 ? tfhd.u32() : defaults.size,
      flags: tfhdFlags & 0x20 ? tfhd.u32() : defaults.flags,
    };

    const tfdt = parts.find((entry) => entry.type === "tfdt");
    if (tfdt) {
      const time = reader(tfdt.body);
      const start = time.u32() >>> 24 ? time.u64() : time.u32();
      if (start !== duration) throw new Error("Falta un fragmento");
    }

    parts.filter((entry) => entry.type === "trun").forEach((entry) => {
      const trun = reader(entry.body);
      const flags = trun.u32() & 0xffffff;
      const count = trun.u32();
      if (!(flags & 0x1)) throw new Error("Fragmento sin posición");
      const start = moof.start + trun.i32();
      const firstFlags = flags & 0x4 ? trun.u32() : null;
      let size = 0;
      for (let index = 0; index < count; index += 1) {
        const sample = {
          duration: flags & 0x100 ? trun.u32() : base.duration,
          size: flags & 0x200 ? trun.u32() : base.size,
          flags: flags & 0x400 ? trun.u32() : index === 0 && firstFlags !== null ? firstFlags : base.flags,
          shift: flags & 0x800 ? trun.i32() : 0,
        };
        samples.push(sample);
        size += sample.size;
        duration += sample.duration;
      }
      if (start + size > file.length) throw new Error("MP4 cortado");
      chunks.push({ data: file.subarray(start, start + size), count, end: duration });
    });
  });
  if (samples.length === 0) throw new Error("MP4 sin contenido");

  const timescale = new DataView(mdhd.buffer, mdhd.byteOffset).getUint32(12);
  return { trak, mdhd, timescale, samples, chunks, duration, seconds: duration / timescale };
}

function buildTrak(track, id) {
  const { trak, mdhd, samples, chunks, duration } = track;
  const mdia = child(trak, "mdia");
  const minf = child(mdia, "minf");
  const movieDuration = Math.round(track.seconds * MOVIE_TIMESCALE);
  const full = (type, flags, values) => box(type, u32s([flags, ...values]));

  const times = runs(samples.map((sample) => sample.duration));
  const shifts = runs(samples.map((sample) => sample.shift));
  const syncs = samples.flatMap((sample, index) => (sample.flags & NON_SYNC_SAMPLE ? [] : [index + 1]));
  const perChunk = chunks.flatMap(({ count }, index) => (index > 0 && chunks[index - 1].count === count ? [] : [index + 1, count, 1]));

  const stbl = box(
    "stbl",
    box("stsd", child(minf, "stbl", "stsd")),
    full("stts", 0, [times.length, ...times.flat()]),
    ...(shifts.some(([, shift]) => shift !== 0) ? [full("ctts", 0x01000000, [shifts.length, ...shifts.flat()])] : []),
    ...(syncs.length < samples.length ? [full("stss", 0, [syncs.length, ...syncs])] : []),
    full("stsz", 0, [0, samples.length, ...samples.map((sample) => sample.size)]),
    full("stsc", 0, [perChunk.length / 3, ...perChunk]),
    full("stco", 0, [chunks.length, ...chunks.map((chunk) => chunk.offset)]),
  );
  // El sonido trae un arranque que se salta; sin esto quedaría desfasado de la imagen.
  const edits = boxes(trak).filter((entry) => entry.type === "edts").map((entry) => {
    const elst = child(entry.body, "elst");
    const fields = reader(elst);
    fields.u32();
    if (fields.u32() !== 1) throw new Error("Edición de tiempo no soportada");
    fields.u32();
    const skipped = fields.i32() / track.timescale;
    return box("edts", box("elst", patched(elst, { 8: Math.round((track.seconds - skipped) * MOVIE_TIMESCALE) })));
  });

  return box(
    "trak",
    box("tkhd", patched(child(trak, "tkhd"), { 12: id, 20: movieDuration })),
    ...edits,
    box(
      "mdia",
      box("mdhd", patched(mdhd, { 16: duration })),
      box("hdlr", child(mdia, "hdlr")),
      box("minf", ...boxes(minf).filter((entry) => entry.type !== "stbl").map((entry) => entry.bytes), stbl),
    ),
  );
}

// Recibe uno o más archivos de una sola pista y devuelve un Blob con todas.
export function mergeTracks(files) {
  const tracks = files.map(readTrack);
  // Imagen y sonido se alternan por tiempo para que se pueda reproducir sin leer todo el archivo.
  const chunks = tracks
    .flatMap((track) => track.chunks.map((chunk) => ({ chunk, end: chunk.end / track.timescale })))
    .sort((a, b) => a.end - b.end)
    .map(({ chunk }) => chunk);

  const ftyp = box("ftyp", new TextEncoder().encode("isom\0\0\x02\0isomiso2mp41"));
  const duration = Math.round(Math.max(...tracks.map((track) => track.seconds)) * MOVIE_TIMESCALE);
  const mvhd = patched(child(files[0], "moov", "mvhd"), { 12: MOVIE_TIMESCALE, 16: duration, 96: tracks.length + 1 });
  const buildMoov = () => box("moov", box("mvhd", mvhd), ...tracks.map((track, index) => buildTrak(track, index + 1)));

  const dataSize = chunks.reduce((total, chunk) => total + chunk.data.length, 8);
  // El índice mide lo mismo sin importar las posiciones: se arma una vez para medirlo y otra ya con ellas.
  chunks.forEach((chunk) => { chunk.offset = 0; });
  let offset = ftyp.length + buildMoov().length + 8;
  if (offset + dataSize > 0xffffffff) throw new Error("Video demasiado grande");
  chunks.forEach((chunk) => {
    chunk.offset = offset;
    offset += chunk.data.length;
  });

  const header = new Uint8Array([...u32s([dataSize]), ...new TextEncoder().encode("mdat")]);
  return new Blob([ftyp, buildMoov(), header, ...chunks.map((chunk) => chunk.data)], { type: "video/mp4" });
}
