// Lector mínimo de ZIP en el navegador para el export de Letterboxd (sin librerías).
// Usa DecompressionStream("deflate-raw"), disponible en todos los navegadores modernos.

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Devuelve { "ruta/archivo.csv": "texto" } solo para los archivos que pasen el filtro. */
export async function readZip(file, wanted = () => true) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer);
  // Fin del directorio central: firma 0x06054b50 cerca del final
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Ese archivo no parece un ZIP válido.");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = {};
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + compSize);
    const raw = method === 0 ? data : method === 8 ? await inflateRaw(data) : null;
    if (raw) out[name] = dec.decode(raw);
  }
  return out;
}

/** Extrae del export de Letterboxd lo que usa CineMatch. */
export async function readLetterboxdExport(file) {
  const files = await readZip(file, (name) => /(^|\/)(watchlist|watched|ratings|profile)\.csv$/i.test(name));
  const pick = (base) => {
    const key = Object.keys(files).find((k) => new RegExp(`(^|/)${base}\\.csv$`, "i").test(k) && !/\/(lists|deleted|orphaned)\//i.test(k));
    return key ? files[key] : "";
  };
  const profile = pick("profile");
  let username = null, name = null;
  if (profile) {
    const [header, row] = profile.replace(/^\uFEFF/, "").split(/\r?\n/);
    const cols = header.split(",").map((c) => c.trim().toLowerCase());
    const vals = (row || "").split(",");
    const at = (c) => (cols.indexOf(c) >= 0 ? (vals[cols.indexOf(c)] || "").replace(/^"|"$/g, "").trim() : "");
    username = at("username") || null;
    name = [at("given name"), at("family name")].filter(Boolean).join(" ") || username;
  }
  return { username, name, csv: pick("watchlist"), watched: pick("watched"), ratings: pick("ratings") };
}
