import {
  LetterboxdError, parseUsername, isShortLink, resolveShortLink, fetchUser, fetchFilmMeta,
  parseWatchlistCsv, parseSeenCsv, fetchSeen, filmKey, slugify, setBase,
} from "./letterboxd.js";
import { aiRecommend } from "./ai.js";
import { Store } from "./store.js";
import { fetchWhere } from "./where.js";
import { isPreviewBot, previewTags, withPreview } from "./preview.js";

const MAX_MEMBERS = 12;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

const fail = (message, status = 400) => json({ error: message }, status);
const rawJson = (text, status = 200) =>
  new Response(text, { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

// ---------- mensajes en inglés (la app detecta el idioma y manda X-Lang: en) ----------
const EN = [
  [/^Sala no encontrada.*/, "Room not found (it may have expired)."],
  [/^No reconozco ese usuario.*/, "That doesn't look like a Letterboxd username or link."],
  [/^No existe el usuario "(.+)" en Letterboxd.*/, 'There is no Letterboxd user "$1" (or their watchlist is private).'],
  [/^Letterboxd ha rechazado la petición \(HTTP (\d+)\).*/, "Letterboxd refused the request (HTTP $1). Try importing your Letterboxd export instead."],
  [/^El archivo es demasiado grande.*/, "That file is too big."],
  [/^No he encontrado películas.*/, "No films found in that file."],
  [/^Indica un nombre.*/, "Please enter a name for this person."],
  [/^Miembro no encontrado.*/, "Member not found."],
  [/^Esta persona no tiene usuario.*/, "This person has no Letterboxd username: upload their export ZIP."],
  [/^Este miembro se añadió por CSV.*/, "This member was added from a CSV: upload the file again."],
  [/^Elige quién eres.*/, "Tell us who you are before voting."],
  [/^La IA no está activada.*/, "AI is not enabled on this deployment."],
  [/^La IA no ha devuelto.*/, "The AI returned no suggestions. The free daily quota may be used up; try \"Similar\" instead."],
  [/^Falta la película.*/, "Missing film."],
  [/^Ya hay demasiadas sugerencias.*/, "This room already has too many suggestions."],
  [/^Escribe tu nombre.*/, "Enter your name."],
  [/^Ya hay alguien que se llama (.+)\. Si.*/, "Someone called $1 is already here. If that's you, tap your name."],
  [/^Máximo (\d+) personas por sala.*/, "Maximum $1 people per room."],
  [/^El CSV no tiene columna.*/, "That CSV has no 'Name' column. Use watchlist.csv from your Letterboxd export."],
  [/^Demasiadas peticiones.*/, "Too many requests. Wait a moment and try again."],
  [/^Ruta no encontrada.*/, "Not found."],
];
function toEnglish(msg) {
  for (const [re, en] of EN) if (re.test(msg)) return msg.replace(re, en);
  return msg;
}

// ---------- límite de peticiones por IP (aproximado: por instancia del Worker) ----------
const buckets = new Map();
function limited(ip, kind, max, windowMs) {
  const now = Date.now();
  const key = kind + ":" + ip;
  let b = buckets.get(key);
  if (!b || now - b.t > windowMs) buckets.set(key, (b = { t: now, n: 0 }));
  b.n++;
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v.t > 600000) buckets.delete(k);
  return b.n > max;
}
const LIMITS = {
  create: [8, 600000], // 8 salas cada 10 min
  letterboxd: [25, 600000], // añadir/actualizar perfiles
  ai: [10, 600000],
  write: [120, 60000], // votos, vetos...
};

// ---------- caché de perfiles de Letterboxd (varias personas abren la sala a la vez) ----------
async function cachedLetterboxd(kind, username, fetcher, maxAgeS = 600) {
  const cache = caches.default;
  const key = new Request(`https://lb-cache.internal/v1/${kind}/${encodeURIComponent(username)}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  const data = await fetcher(username);
  await cache.put(key, new Response(JSON.stringify(data), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${maxAgeS}` },
  })).catch(() => {});
  return data;
}

function randomId(len = 6) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

function normalizeFilms(films) {
  const out = [];
  const seen = new Set();
  for (const f of films) {
    const k = filmKey(f.name, f.year);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ k, s: f.slug || null, n: f.name, y: f.year || null });
  }
  return out;
}

const MAX_SEEN = 4000;

/** Vistas en formato compacto: {k, s, n, y, r (estrellas), l (me gusta), d (fecha)} */
function normalizeSeen(films) {
  const out = new Map();
  for (const f of films) {
    const k = filmKey(f.name, f.year);
    out.set(k, { k, s: f.slug || null, n: f.name, y: f.year || null, r: f.rating ?? null, l: f.liked ? 1 : 0, d: f.date || null });
  }
  return [...out.values()];
}

/** Une vistas nuevas con las que ya había (el RSS solo trae las últimas). */
function mergeSeen(old = [], fresh = []) {
  const map = new Map(old.map((f) => [f.k, f]));
  for (const f of fresh) {
    const prev = map.get(f.k);
    map.set(f.k, prev ? { ...prev, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null && v !== 0)) } : f);
  }
  return [...map.values()].slice(-MAX_SEEN);
}

function upsertMember(room, data) {
  const existing = room.members.find(
    (m) => (data.username && m.username === data.username) || (!data.username && m.name.toLowerCase() === data.name.toLowerCase()),
  );
  if (existing) {
    Object.assign(existing, data, { id: existing.id });
    return existing;
  }
  if (room.members.length >= MAX_MEMBERS) throw new LetterboxdError(`Máximo ${MAX_MEMBERS} personas por sala.`);
  const member = { id: randomId(8), ...data };
  room.members.push(member);
  return member;
}

// ---------- caché de fichas de película (Cache API: gratis y sin límite de escrituras) ----------
const FILM_CACHE_VERSION = "v2"; // v2: incluye ids de TMDB e IMDb

async function getFilmMeta(slug, budget) {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
  const cache = caches.default;
  const key = new Request(`https://film-cache.internal/${FILM_CACHE_VERSION}/${slug}`);
  const hit = await cache.match(key);
  if (hit) return hit.json();
  if (budget.left <= 0) return undefined; // sin presupuesto: que el cliente lo pida otra vez
  budget.left--;
  const meta = await fetchFilmMeta(slug);
  await cache.put(key, new Response(JSON.stringify(meta), {
    headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${meta ? 2592000 : 86400}` },
  }));
  return meta;
}

/**
 * Encuentra la ficha de una película a partir de su slug o, si viene de un CSV,
 * probando slugs probables a partir del título y el año.
 * Devuelve la ficha, null si no existe, o undefined si se agotó el presupuesto.
 */
async function resolveFilm(it, budget) {
  const candidates = [];
  if (it.s && /^[a-z0-9-]+$/.test(it.s)) candidates.push(it.s);
  else if (it.n) {
    const base = slugify(String(it.n));
    if (base) {
      // La más conocida suele tener el slug "limpio"; el sufijo de año es para homónimas.
      candidates.push(base);
      if (it.y) candidates.push(`${base}-${it.y}`);
    }
  }
  for (const c of candidates) {
    const m = await getFilmMeta(c, budget);
    if (m === undefined) return undefined;
    if (!m) continue;
    if (it.s || !it.y || !m.y || Math.abs(m.y - it.y) <= 1) return m;
  }
  return null;
}

async function readBody(request) {
  try { return await request.json(); } catch { return {}; }
}

async function handleApi(request, env, url) {
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const method = request.method;
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const kind = parts[0] !== "rooms" || method === "GET" ? null // fichas, plataformas y sondeo: baratos y con caché
    : parts.length === 1 && method === "POST" ? "create"
    : parts[2] === "members" && method === "POST" ? "letterboxd"
    : parts[2] === "ai" ? "ai"
    : "write";
  if (kind && limited(ip, kind, ...LIMITS[kind])) return fail("Demasiadas peticiones. Espera un momento y vuelve a intentarlo.", 429);

  // GET /api/poster?slug=...&name=...&year=...
  if (parts[0] === "poster" && method === "GET") {
    const budget = { left: 3 };
    const meta = await resolveFilm(
      { s: url.searchParams.get("slug"), n: url.searchParams.get("name"), y: Number(url.searchParams.get("year")) || null },
      budget,
    );
    if (meta && meta.p) return new Response(null, { status: 302, headers: { Location: meta.p, "Cache-Control": "public, max-age=604800" } });
    return new Response("Not found", { status: 404, headers: { "Cache-Control": "public, max-age=86400" } });
  }

  // POST /api/films  { items: [{k, s, n, y}] }  -> { metas: { k: meta | null }, pending: [k] }
  if (parts[0] === "films" && method === "POST") {
    const body = await readBody(request);
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 60);
    const budget = { left: 40 }; // límite de subpeticiones por invocación en el plan gratuito
    const metas = {};
    const pending = [];
    for (let i = 0; i < items.length; i += 8) {
      await Promise.all(items.slice(i, i + 8).map(async (it) => {
        const k = String(it.k || "");
        if (!k) return;
        try {
          const m = await resolveFilm(it, budget);
          if (m === undefined) pending.push(k); else metas[k] = m;
        } catch { pending.push(k); }
      }));
    }
    return json({ metas, pending });
  }

  // POST /api/where  { items: [{k, t, i, n, y}], country }  -> dónde ver cada película
  if (parts[0] === "where" && method === "POST") {
    const body = await readBody(request);
    const country = /^[A-Z]{2}$/.test(body.country || "") ? body.country : "ES";
    const language = /^[a-z]{2}$/.test(body.language || "") ? body.language : "es";
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 40);
    const cache = caches.default;
    const where = {};
    const pending = [];
    // Plan gratuito: máx. 50 subpeticiones por invocación (cache.match/put y fetch cuentan todas).
    let used = 0;
    const take = (n) => (used + n <= 45 ? ((used += n), true) : false);
    for (let i = 0; i < items.length; i += 6) {
      await Promise.all(items.slice(i, i + 6).map(async (it) => {
        const k = String(it.k || "");
        if (!k || !it.n) return;
        try {
          const id = it.t ? `t${Number(it.t)}` : `n-${slugify(String(it.n))}-${Number(it.y) || ""}`;
          const key = new Request(`https://where-cache.internal/v1/${country}/${id}`);
          if (!take(1)) { pending.push(k); return; }
          const hit = await cache.match(key);
          if (hit) { where[k] = await hit.json(); return; }
          if (!take(2)) { pending.push(k); return; }
          const w = await fetchWhere({ title: String(it.n), year: Number(it.y) || null, tmdb: it.t || null, imdb: it.i || null }, country, language);
          where[k] = w;
          // la disponibilidad cambia: 12 h de caché
          await cache.put(key, new Response(JSON.stringify(w), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=43200" } }));
        } catch { if (!(k in where)) pending.push(k); }
      }));
    }
    return json({ where, pending });
  }

  // POST /api/rooms
  if (parts[0] !== "rooms") return fail("Ruta no encontrada", 404);
  if (!env.DB) return fail("Falta la base de datos (binding DB de D1).", 500);
  const store = await new Store(env).init();

  if (parts.length === 1 && method === "POST") {
    const body = await readBody(request);
    const name = String(body.name || "").trim().slice(0, 60) || "Noche de cine";
    let id;
    do id = randomId(10); while (await store.exists(id)); // 31^10 combinaciones: imposible de adivinar
    await store.createRoom(id, name);
    return rawJson(await store.roomJson(id), 201);
  }

  const roomId = parts[1] || "";
  const sub = parts[2];
  // ?have=id.rev,id.rev: personas cuyos datos ya tiene el cliente (no se reenvían)
  const have = new Map(String(url.searchParams.get("have") || "").split(",").map((x) => x.split("."))
    .filter(([id, rev]) => id && rev).map(([id, rev]) => [id, Number(rev)]));
  const roomOut = async (extra = null) => {
    const text = await store.roomJson(roomId, have);
    if (!text) return fail("Sala no encontrada (puede que haya caducado).", 404);
    return rawJson(extra ? `{"room":${text},${JSON.stringify(extra).slice(1)}` : `{"room":${text}}`);
  };

  // GET /api/rooms/:id[?since=updatedAt]  -> {unchanged:true} si no ha cambiado (lee 1 sola fila)
  if (!sub && method === "GET") {
    const since = url.searchParams.get("since");
    if (since) {
      const v = await store.version(roomId);
      if (v === null) return fail("Sala no encontrada (puede que haya caducado).", 404);
      if (String(v) === since) return json({ unchanged: true, updatedAt: v });
    }
    const text = await store.roomJson(roomId, have);
    return text ? rawJson(text) : fail("Sala no encontrada (puede que haya caducado).", 404);
  }

  // votos, vetos, sugerencias y "la vemos": no hace falta cargar a las personas
  if (["votes", "vetoes", "extras", "watched"].includes(sub) && method === "POST") {
    if ((await store.version(roomId)) === null) return fail("Sala no encontrada (puede que haya caducado).", 404);
    const body = await readBody(request);
    if (sub === "votes" || sub === "vetoes") {
      const { film, voter } = body;
      if (!film || !(await store.memberExists(roomId, voter))) return fail("Elige quién eres antes de votar.");
      await store.toggleMark(roomId, sub === "votes" ? "vote" : "veto", String(film).slice(0, 160), String(voter));
    } else if (sub === "extras") {
      const { film, by } = body;
      if (!film || !film.k || !film.n) return fail("Falta la película.");
      const ok = await store.toggleExtra(roomId, {
        k: String(film.k).slice(0, 160), s: film.s ? String(film.s).slice(0, 120) : null,
        n: String(film.n).slice(0, 150), y: Number(film.y) || null,
        by: (await store.memberExists(roomId, by)) ? String(by) : null, why: String(film.why || "").slice(0, 300),
      });
      if (!ok) return fail("Ya hay demasiadas sugerencias en la sala.");
    } else {
      const { film, info } = body;
      if (!film) return fail("Falta la película.");
      const clean = info && info.n
        ? { n: String(info.n).slice(0, 150), y: Number(info.y) || null, s: info.s ? String(info.s).slice(0, 120) : null }
        : null;
      await store.toggleWatched(roomId, String(film).slice(0, 160), clean);
    }
    return roomOut();
  }

  const room = await store.getRoom(roomId);
  if (!room) return fail("Sala no encontrada (puede que haya caducado).", 404);
  // "member" en la respuesta no necesita las listas enteras (ya van en la sala)
  const strip = ({ films, seen, ...m }) => ({ ...m, films: { length: films?.length || 0 }, seen: seen ? { length: seen.length } : null });

  // PATCH /api/rooms/:id  { name }
  if (!sub && method === "PATCH") {
    const body = await readBody(request);
    const name = String(body.name || "").trim().slice(0, 60);
    if (name) await store.renameRoom(room.id, name);
    return roomOut();
  }

  if (sub === "members") {
    const mid = parts[3];

    // POST /api/rooms/:id/members  { input }  -> perfil de Letterboxd
    if (!mid && method === "POST") {
      const body = await readBody(request);
      const input = String(body.input || "");
      let username = parseUsername(input);
      if (!username && isShortLink(input)) username = await resolveShortLink(input);
      if (!username) return fail("No reconozco ese usuario o enlace de Letterboxd.");
      const data = await cachedLetterboxd("watchlist", username, fetchUser);
      const member = upsertMember(room, {
        username,
        name: data.displayName || username,
        avatar: data.avatar,
        source: "letterboxd",
        truncated: data.truncated,
        films: normalizeFilms(data.films),
        syncedAt: Date.now(),
      });
      await store.saveMember(room.id, member);
      return roomOut({ member: strip(member) });
    }

    // POST /api/rooms/:id/members/quick  { name, picks: [claves] }  -> entrar solo con el nombre
    if (mid === "quick" && method === "POST") {
      const body = await readBody(request);
      const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 30);
      if (!name) return fail("Escribe tu nombre.");
      if (room.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) {
        return fail(`Ya hay alguien que se llama ${name}. Si eres tú, toca tu nombre.`, 409);
      }
      const member = upsertMember(room, { username: null, name, avatar: null, source: "quick", truncated: false, films: [], syncedAt: Date.now() });
      await store.saveMember(room.id, member);
      const picks = Array.isArray(body.picks) ? [...new Set(body.picks.map((k) => String(k).slice(0, 160)))].slice(0, 60) : [];
      if (picks.length) await store.addVotes(room.id, member.id, picks);
      return roomOut({ member: strip(member) });
    }

    // POST /api/rooms/:id/members/csv  { name, csv, username?, watched?, ratings? }
    // Sirve para el CSV de la watchlist y para el export ZIP completo (leído en el navegador).
    if (mid === "csv" && method === "POST") {
      const body = await readBody(request);
      const csv = String(body.csv || "");
      const watched = String(body.watched || "");
      const ratings = String(body.ratings || "");
      if (csv.length + watched.length + ratings.length > 6_000_000) return fail("El archivo es demasiado grande.");
      const films = csv ? parseWatchlistCsv(csv) : [];
      const seen = normalizeSeen(parseSeenCsv(watched, ratings));
      if (!films.length && !seen.length) return fail("No he encontrado películas en ese archivo.");
      const username = parseUsername(String(body.username || "")) || null;
      const existing = username && room.members.find((m) => m.username === username);
      let member;
      if (existing) {
        // ya estaba (por usuario de Letterboxd): completamos sus datos
        if (films.length) existing.films = normalizeFilms(films);
        if (seen.length) Object.assign(existing, { seen: mergeSeen(existing.seen, seen), seenSource: "zip", seenComplete: true, seenAt: Date.now() });
        existing.syncedAt = Date.now();
        member = existing;
      } else {
        const name = String(body.name || username || "").trim().slice(0, 40);
        if (!name) return fail("Indica un nombre para esta persona.");
        member = upsertMember(room, {
          username, name, avatar: null, source: username ? "letterboxd" : "csv", truncated: false,
          films: normalizeFilms(films), syncedAt: Date.now(),
          ...(seen.length ? { seen: mergeSeen([], seen), seenSource: "zip", seenComplete: true, seenAt: Date.now() } : {}),
        });
      }
      await store.saveMember(room.id, member);
      return roomOut({ member: strip(member) });
    }

    const member = room.members.find((m) => m.id === mid);
    if (!member) return fail("Miembro no encontrado.", 404);

    // POST /api/rooms/:id/members/:mid/seen  -> sincroniza vistas y notas desde Letterboxd
    if (parts[4] === "seen" && method === "POST") {
      if (!member.username) return fail("Esta persona no tiene usuario de Letterboxd: sube su export ZIP.");
      const data = await cachedLetterboxd("seen", member.username, fetchSeen);
      const latest = normalizeSeen(data.films);
      // Si ya tenía el historial completo (ZIP o /films/), el RSS solo añade lo último.
      const complete = data.complete || (member.seenComplete && data.source === "rss");
      Object.assign(member, {
        seen: data.source === "films" ? mergeSeen([], latest) : mergeSeen(member.seen, latest),
        seenSource: data.source === "rss" && member.seenSource && member.seenSource !== "rss" ? member.seenSource : data.source,
        seenComplete: !!complete,
        seenAt: Date.now(),
      });
      await store.saveMember(room.id, member);
      return roomOut({ member: strip(member), source: data.source, count: latest.length });
    }

    // POST /api/rooms/:id/members/:mid/refresh
    if (parts[4] === "refresh" && method === "POST") {
      if (member.source !== "letterboxd") return fail("Este miembro se añadió por CSV: vuelve a subir el archivo.");
      // botón ⟳: como mucho una lectura real cada 2 minutos por usuario
      const data = await cachedLetterboxd("watchlist-refresh", member.username, fetchUser, 120);
      Object.assign(member, {
        name: data.displayName || member.username, avatar: data.avatar,
        truncated: data.truncated, films: normalizeFilms(data.films), syncedAt: Date.now(),
      });
      await store.saveMember(room.id, member);
      return roomOut({ member: strip(member) });
    }

    // DELETE /api/rooms/:id/members/:mid
    if (!parts[4] && method === "DELETE") {
      await store.deleteMember(room.id, mid);
      return roomOut();
    }
  }

  // POST /api/rooms/:id/ai  { mood, minRuntime, maxRuntime, exclude: [titles] }
  if (sub === "ai" && method === "POST") {
    if (!env.AI) return fail("La IA no está activada en este despliegue (falta el binding AI de Workers AI).", 501);
    const body = await readBody(request);
    try {
      const recs = await aiRecommend(env.AI, room, {
        mood: String(body.mood || "").slice(0, 200),
        minRuntime: Number(body.minRuntime) || 0,
        maxRuntime: Number(body.maxRuntime) || 0,
        exclude: Array.isArray(body.exclude) ? body.exclude.slice(0, 60).map(String) : [],
        lang: request.headers.get("X-Lang") === "en" ? "en" : "es",
      });
      return json({ recs });
    } catch (e) {
      return fail(e.message, 503);
    }
  }

  return fail("Ruta no encontrada", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (env.LETTERBOXD_BASE) setBase(env.LETTERBOXD_BASE);
    if (url.pathname.startsWith("/api/")) {
      let res;
      try {
        res = await handleApi(request, env, url);
      } catch (err) {
        if (err instanceof LetterboxdError) res = fail(err.message, err.status);
        else { console.error(err); res = fail("Error interno: " + (err && err.message), 500); }
      }
      if (res.status >= 400 && request.headers.get("X-Lang") === "en") {
        const data = await res.clone().json().catch(() => null);
        if (data && data.error) return json({ error: toEnglish(data.error) }, res.status);
      }
      return res;
    }
    const page = await env.ASSETS.fetch(request);
    // el nombre de la sala solo se busca cuando lo pide la vista previa de un chat o red social
    const roomId = url.pathname.match(/^\/r\/([a-z0-9]+)/)?.[1];
    let name = "";
    if (roomId && isPreviewBot(request.headers.get("User-Agent"))) name = await new Store(env).roomName(roomId).catch(() => "");
    return withPreview(page, previewTags(url, name));
  },
};
