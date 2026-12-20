// Utilidades para leer datos públicos de Letterboxd (no hay API pública abierta).

let BASE = "https://letterboxd.com";
/** Solo para pruebas locales: apunta a un servidor falso. */
export function setBase(url) { BASE = url.replace(/\/$/, ""); }
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
export const MAX_PAGES = 40; // límite de subpeticiones del plan gratuito de Workers (50)

const RESERVED = new Set(["film", "films", "list", "lists", "members", "search", "settings", "activity", "journal", "showdown", "about", "pro", "sign-in", "create-account"]);

export class LetterboxdError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function decodeEntities(str = "") {
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

export function slugify(str = "") {
  return str
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Clave común para cruzar películas de distintas fuentes (scraping y CSV). */
export function filmKey(name, year) {
  return slugify(name) + (year ? `|${year}` : "");
}

/** Extrae el nombre de usuario de "usuario", "@usuario" o cualquier URL de perfil. */
export function parseUsername(input = "") {
  let s = input.trim();
  if (!s) return null;
  s = s.replace(/^@/, "");
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?letterboxd\.com\/([^/?#\s]+)/i);
  if (m) s = m[1];
  else if (/[/.:]/.test(s)) return null;
  s = s.toLowerCase();
  if (!/^[a-z0-9_]{1,40}$/.test(s) || RESERVED.has(s)) return null;
  return s;
}

export function isShortLink(input = "") {
  return /^(?:https?:\/\/)?boxd\.it\/[A-Za-z0-9]+\/?$/.test(input.trim());
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeEntities(m[1]) : null;
}

function splitNameYear(full) {
  const m = full.match(/^(.*)\s\((\d{4})\)$/);
  return m ? { name: m[1].trim(), year: Number(m[2]) } : { name: full.trim(), year: null };
}

/**
 * Lee las películas de una página de watchlist. Soporta el marcado antiguo
 * (data-film-slug + <img alt>) y el nuevo (componente LazyPoster con data-item-*).
 */
export function parseWatchlistPage(html) {
  const films = [];
  const seen = new Set();
  const tagRe = /<(?:div|li|a)\b[^>]*\sdata-(?:item|film)-slug="[^"]+"[^>]*>/g;
  let m;
  while ((m = tagRe.exec(html))) {
    const tag = m[0];
    const slug = attr(tag, "data-item-slug") || attr(tag, "data-film-slug");
    if (!slug || seen.has(slug)) continue;
    let full = attr(tag, "data-item-full-display-name") || attr(tag, "data-item-name") || attr(tag, "data-film-name");
    if (!full) {
      const after = html.slice(m.index, m.index + 1500);
      const alt = after.match(/<img\b[^>]*\salt="([^"]*)"/);
      if (alt) full = decodeEntities(alt[1]).replace(/^Poster for /, "");
    }
    if (!full) full = slug.replace(/-/g, " ");
    let { name, year } = splitNameYear(full);
    const ry = attr(tag, "data-film-release-year");
    if (!year && ry && /^\d{4}$/.test(ry)) year = Number(ry);
    seen.add(slug);
    films.push({ slug, name, year });
  }
  return films;
}

export function parseProfile(html) {
  const og = html.match(/<meta property="og:title" content="([^"]*)"/);
  let displayName = og ? decodeEntities(og[1]) : null;
  if (displayName) displayName = displayName.replace(/[’']s? (profile|watchlist).*$/i, "").trim() || null;
  const av = html.match(/<div class="profile-avatar">[\s\S]*?<img[^>]*src="([^"]+)"/) ||
    html.match(/class="avatar[^"]*"[^>]*>\s*<img[^>]*src="([^"]+)"/);
  return { displayName, avatar: av ? decodeEntities(av[1]).replace(/size=\d+/, "size=96") : null };
}

export function parsePosterFromFilmPage(html) {
  const ld = html.match(/"image"\s*:\s*"(https:[^"]+)"/);
  if (ld) return ld[1].replace(/\\\//g, "/");
  const og = html.match(/<meta property="og:image" content="([^"]+)"/);
  return og ? decodeEntities(og[1]) : null;
}

/** CSV exportado desde Letterboxd (watchlist.csv): Date,Name,Year,Letterboxd URI */
export function parseWatchlistCsv(text) {
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (!rows.length) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iName = header.indexOf("name");
  const iYear = header.indexOf("year");
  const iUri = header.indexOf("letterboxd uri");
  if (iName === -1) throw new LetterboxdError("El CSV no tiene columna 'Name'. Usa el watchlist.csv de la exportación de Letterboxd.");
  const films = [];
  for (const r of rows.slice(1)) {
    const name = (r[iName] || "").trim();
    if (!name) continue;
    const year = iYear >= 0 && /^\d{4}$/.test((r[iYear] || "").trim()) ? Number(r[iYear]) : null;
    const uri = iUri >= 0 ? (r[iUri] || "").trim() : "";
    films.push({ slug: null, name, year, uri: uri || null });
  }
  return films;
}

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim()));
}

async function lbFetch(path, opts = {}) {
  const url = path.startsWith("http") ? path : BASE + path;
  return fetch(url, {
    redirect: opts.redirect || "follow",
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en" },
    cf: { cacheTtl: 300 },
  });
}

export async function resolveShortLink(input) {
  const url = input.trim().replace(/^(?!https?:\/\/)/, "https://");
  const res = await lbFetch(url);
  return parseUsername(res.url);
}

/** Descarga perfil + todas las páginas de la watchlist de un usuario. */
/** Nº total de páginas según el paginador de la página 1. */
export function parseLastPage(html, username) {
  let last = 1;
  const re = new RegExp(`/${username}/watchlist/page/(\\d+)/`, "gi");
  for (const m of html.matchAll(re)) last = Math.max(last, Number(m[1]));
  return last;
}

async function fetchWatchlistPage(username, page) {
  const res = await lbFetch(`/${username}/watchlist/page/${page}/`);
  if (!res.ok) {
    if (page === 1 && res.status === 404) throw new LetterboxdError(`No existe el usuario "${username}" en Letterboxd (o su watchlist es privada).`, 404);
    if (page === 1) throw new LetterboxdError(`Letterboxd ha rechazado la petición (HTTP ${res.status}). Prueba a subir el CSV de la watchlist.`, 502);
    return "";
  }
  return res.text();
}

/** Descarga todas las páginas de la watchlist de un usuario (la 1ª primero, el resto en paralelo). */
export async function fetchUser(username) {
  // El perfil suele estar tras un reto anti-bots; la watchlist no. Nombre y avatar salen de la página 1.
  const first = await fetchWatchlistPage(username, 1);
  const profile = parseProfile(first);
  const lastPage = parseLastPage(first, username);
  const pages = Math.min(lastPage, MAX_PAGES);
  const rest = [];
  for (let i = 2; i <= pages; i += 6) {
    const batch = [];
    for (let p = i; p < i + 6 && p <= pages; p++) batch.push(fetchWatchlistPage(username, p));
    rest.push(...(await Promise.all(batch)));
  }
  // Por si cambia el paginador: seguir el enlace "siguiente" mientras exista.
  const hasNext = (html) => /<a [^>]*class="next"|<a [^>]*rel="next"/.test(html);
  let page = pages;
  while (hasNext(rest.length ? rest[rest.length - 1] : first) && page < MAX_PAGES) {
    const html = await fetchWatchlistPage(username, ++page);
    if (!html) break;
    rest.push(html);
  }
  const truncated = page >= MAX_PAGES && (lastPage > MAX_PAGES || hasNext(rest[rest.length - 1] || first));
  const films = [];
  const seen = new Set();
  for (const html of [first, ...rest]) {
    for (const f of parseWatchlistPage(html)) if (!seen.has(f.slug)) { seen.add(f.slug); films.push(f); }
  }
  return { username, ...profile, films, truncated };
}


// ---------- Ficha de película: duración, géneros, nota, director y similares ----------

function isoDurationToMinutes(iso) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?/.exec(iso || "");
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] || 0) * 60 + Number(m[2] || 0);
}

export function parseFilmMeta(html, slug) {
  let ld = {};
  const ldm = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (ldm) {
    try { ld = JSON.parse(ldm[1].replace(/\/\*\s*<!\[CDATA\[\s*\*\/|\/\*\s*\]\]>\s*\*\//g, "").trim()); } catch { ld = {}; }
  }
  const og = html.match(/<meta property="og:title" content="([^"]*)"/);
  const { name, year } = og ? splitNameYear(decodeEntities(og[1])) : { name: ld.name || slug, year: null };
  let runtime = isoDurationToMinutes(ld.duration);
  if (!runtime) {
    const rm = html.match(/(\d+)&nbsp;mins?/);
    if (rm) runtime = Number(rm[1]);
  }
  const rating = ld.aggregateRating && typeof ld.aggregateRating.ratingValue === "number" ? ld.aggregateRating.ratingValue : null;
  const genres = Array.isArray(ld.genre) ? ld.genre : ld.genre ? [ld.genre] : [];
  const directors = (Array.isArray(ld.director) ? ld.director : ld.director ? [ld.director] : []).map((d) => d && d.name).filter(Boolean);
  let similar = [];
  const si = html.indexOf('similar/">Similar Films');
  if (si >= 0) {
    const end = html.indexOf("</section>", si);
    similar = parseWatchlistPage(html.slice(si, end > si ? end : si + 20000)).slice(0, 12);
  }
  const tmdb = (html.match(/data-tmdb-id="(\d+)"/) || [])[1];
  const imdb = (html.match(/imdb\.com\/title\/(tt\d+)/) || [])[1];
  return {
    s: slug, n: name || ld.name || slug, y: year,
    t: tmdb ? Number(tmdb) : null, i: imdb || null,
    r: runtime || null, g: genres, rt: rating, d: directors.slice(0, 2),
    p: typeof ld.image === "string" ? ld.image : parsePosterFromFilmPage(html),
    sim: similar.map((f) => ({ s: f.slug, n: f.name, y: f.year })),
  };
}

/** Descarga la ficha de una película. null si no existe. */
export async function fetchFilmMeta(slug) {
  const res = await lbFetch(`/film/${slug}/`);
  if (res.status === 404) return null;
  if (!res.ok) throw new LetterboxdError(`HTTP ${res.status}`, 502);
  // Letterboxd redirige slugs antiguos; nos quedamos con el definitivo.
  const finalSlug = (res.url.match(/\/film\/([a-z0-9-]+)\//) || [])[1] || slug;
  return parseFilmMeta(await res.text(), finalSlug);
}

// ---------- Películas vistas y notas ----------
// Fuentes, de más completa a menos: export ZIP (en el navegador) > /usuario/films/ > RSS (últimas ~50).

/** Página de /usuario/films/: slug, título y nota (rated-N = N medias estrellas). */
export function parseFilmsPage(html) {
  const out = [];
  const seen = new Set();
  const chunks = html.split(/<li\b[^>]*class="[^"]*(?:griditem|poster-container)[^"]*"/).slice(1);
  for (const chunk of chunks) {
    const [f] = parseWatchlistPage(chunk);
    if (!f || seen.has(f.slug)) continue;
    seen.add(f.slug);
    const r = chunk.match(/\brated-(\d+)\b/);
    out.push({ ...f, rating: r ? Number(r[1]) / 2 : null, liked: /\bliked\b|icon-liked/.test(chunk) });
  }
  return out;
}

/** RSS del diario: últimas entradas con nota y "me gusta". */
export function parseRss(xml) {
  const out = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const get = (tag) => {
      const m = item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
      return m ? decodeEntities(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "").trim()) : null;
    };
    const name = get("letterboxd:filmTitle");
    if (!name) continue; // entradas de listas, no de películas
    const link = get("link") || "";
    const slug = (link.match(/\/film\/([a-z0-9-]+)\//) || [])[1] || null;
    const rating = get("letterboxd:memberRating");
    out.push({
      slug, name, year: Number(get("letterboxd:filmYear")) || null,
      rating: rating ? Number(rating) : null, liked: get("letterboxd:memberLike") === "Yes",
      date: get("letterboxd:watchedDate"),
    });
  }
  return out;
}

/** watched.csv + ratings.csv del export de Letterboxd. */
export function parseSeenCsv(watchedCsv = "", ratingsCsv = "") {
  const byKey = new Map();
  const read = (text, withRating) => {
    if (!text) return;
    const rows = parseCsv(text.replace(/^\uFEFF/, ""));
    const h = (rows[0] || []).map((x) => x.trim().toLowerCase());
    const iN = h.indexOf("name"), iY = h.indexOf("year"), iR = h.indexOf("rating"), iD = h.indexOf("date");
    if (iN < 0) return;
    for (const r of rows.slice(1)) {
      const name = (r[iN] || "").trim();
      if (!name) continue;
      const year = /^\d{4}$/.test((r[iY] || "").trim()) ? Number(r[iY]) : null;
      const k = filmKey(name, year);
      const e = byKey.get(k) || { slug: null, name, year, rating: null, liked: false, date: null };
      if (withRating && iR >= 0 && r[iR]) e.rating = Number(r[iR]) || null;
      if (iD >= 0 && r[iD] && (!e.date || r[iD] > e.date)) e.date = r[iD];
      byKey.set(k, e);
    }
  };
  read(watchedCsv, false);
  read(ratingsCsv, true);
  return [...byKey.values()];
}

export const MAX_SEEN_PAGES = 40; // 72 por página ≈ 2.900 películas

/** Vistas de un usuario. Intenta /films/ y, si Letterboxd lo bloquea, el RSS. */
export async function fetchSeen(username) {
  const first = await lbFetch(`/${username}/films/`);
  if (first.ok) {
    const html = await first.text();
    const lastPage = Math.min(MAX_SEEN_PAGES, (() => {
      let last = 1;
      for (const m of html.matchAll(new RegExp(`/${username}/films/page/(\\d+)/`, "gi"))) last = Math.max(last, Number(m[1]));
      return last;
    })());
    const pages = [html];
    for (let i = 2; i <= lastPage; i += 6) {
      const batch = [];
      for (let p = i; p < i + 6 && p <= lastPage; p++) batch.push(lbFetch(`/${username}/films/page/${p}/`).then((r) => (r.ok ? r.text() : "")));
      pages.push(...(await Promise.all(batch)));
    }
    const films = pages.flatMap(parseFilmsPage);
    if (films.length) return { source: "films", films, complete: lastPage < MAX_SEEN_PAGES || !/<a [^>]*class="next"/.test(pages[pages.length - 1]) };
  }
  const rss = await lbFetch(`/${username}/rss/`);
  if (!rss.ok) return { source: "none", films: [], complete: false };
  return { source: "rss", films: parseRss(await rss.text()), complete: false };
}
