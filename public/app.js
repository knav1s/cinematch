import { readLetterboxdExport } from "./zip.js";

const $ = (s) => document.querySelector(s);
const COLORS = ["#f5a524", "#2fcf6f", "#3fb5f0", "#e5484d", "#b07cff", "#ff7ab6", "#4dd4c4", "#e8d04b", "#ff8a4c", "#8fd14f", "#7aa7ff", "#d9a0ff"];
const POLL_MS = 15000;
const GRID_LIMIT = 400;

const state = {
  room: null,
  mode: "common",
  min: null,
  search: "",
  sort: "match",
  hideWatched: true, // vetadas
  hideSeen: true, // vistas por alguien (o por el grupo)
  maxRuntime: 0,
  minRuntime: 0,
  genre: "",
  minRating: 0,
  me: null,
  pickPool: [],
  ideas: [], // última tanda de ideas mostradas
  ideasSeen: new Set(),
  seenIdx: new Map(), // k -> [{ id, r, l }] quién la ha visto y con qué nota
  skipped: new Set(), // descartadas en modo match (solo en este dispositivo)
  matchesShown: new Set(),
  syncing: new Set(),
};

const myUsername = () => localStorage.getItem("myUsername") || "";
const setMyUsername = (u) => u && localStorage.setItem("myUsername", u.toLowerCase());
const stars = (r) => (r ? "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "") : "");

// ---------- utilidades ----------
const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function slugify(str = "") {
  return str.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
const filmKey = (name, year) => slugify(name) + (year ? `|${year}` : "");

const GENRES_ES = {
  Action: "Acción", Adventure: "Aventura", Animation: "Animación", Comedy: "Comedia", Crime: "Crimen",
  Documentary: "Documental", Drama: "Drama", Family: "Familiar", Fantasy: "Fantasía", History: "Historia",
  Horror: "Terror", Music: "Música", Mystery: "Misterio", Romance: "Romance", "Science Fiction": "Ciencia ficción",
  Thriller: "Thriller", "TV Movie": "Telefilm", War: "Bélica", Western: "Western",
};
const genreEs = (g) => GENRES_ES[g] || g;

const fmtRuntime = (m) => (m ? (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`) : "");

let toastTimer;
function toast(msg, error = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", error);
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), error ? 6000 : 3000);
}

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function rememberRoom(room) {
  const list = JSON.parse(localStorage.getItem("recentRooms") || "[]").filter((r) => r.id !== room.id);
  list.unshift({ id: room.id, name: room.name });
  localStorage.setItem("recentRooms", JSON.stringify(list.slice(0, 8)));
}

const memberById = (id) => state.room.members.find((m) => m.id === id);
const memberName = (id) => memberById(id)?.name;

function memberColor(id) {
  const idx = state.room.members.findIndex((m) => m.id === id);
  return COLORS[(idx < 0 ? 0 : idx) % COLORS.length];
}

function avatarHtml(m, tiny = false) {
  const cls = "avatar" + (tiny ? " tiny" : "");
  if (m.avatar && !tiny) return `<img class="${cls}" src="${esc(m.avatar)}" alt="" referrerpolicy="no-referrer">`;
  return `<span class="${cls}" style="background:${memberColor(m.id)}" title="${esc(m.name)}">${esc((m.name || "?")[0].toUpperCase())}</span>`;
}

function filmUrl(f) {
  return f.s ? `https://letterboxd.com/film/${f.s}/` : `https://letterboxd.com/search/films/${encodeURIComponent(f.n + (f.y ? " " + f.y : ""))}/`;
}

function posterUrl(f) {
  const meta = metaCache.get(f.k);
  if (meta && meta.p) return meta.p;
  const p = new URLSearchParams();
  if (f.s) p.set("slug", f.s);
  p.set("name", f.n);
  if (f.y) p.set("year", f.y);
  return "/api/poster?" + p;
}

// ---------- fichas de películas (duración, géneros, nota, similares) ----------
const META_STORE = "filmMeta:v3";
localStorage.removeItem("filmMeta:v1");
localStorage.removeItem("filmMeta:v2");
const metaCache = new Map(); // k -> meta | null (null = no encontrada)
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(META_STORE) || "{}"))) metaCache.set(k, v);
} catch { /* caché corrupta: se ignora */ }

let saveMetaTimer;
function persistMeta() {
  clearTimeout(saveMetaTimer);
  saveMetaTimer = setTimeout(() => {
    try {
      const entries = [...metaCache.entries()].slice(-4000);
      localStorage.setItem(META_STORE, JSON.stringify(Object.fromEntries(entries)));
    } catch { /* localStorage lleno: no pasa nada */ }
  }, 500);
}

const inflight = new Set();
const failed = new Set(); // fallaron en esta sesión: no se reintentan
const metaListeners = new Set();
let metaQueue = [];
let metaRunning = 0;
const metaProgress = { total: 0, done: 0 };

/** Encola las fichas que falten (se piden en lotes de 40). */
function queueMeta(films) {
  const missing = films.filter((f) => !metaCache.has(f.k) && !inflight.has(f.k) && !failed.has(f.k));
  for (const f of missing) inflight.add(f.k);
  if (missing.length) {
    metaQueue.push(...missing.map((f) => ({ k: f.k, s: f.s || null, n: f.n, y: f.y || null, tries: 0 })));
    metaProgress.total += missing.length;
    pumpMeta();
  }
}

/** Como queueMeta, pero resuelve cuando todas estén cargadas (o hayan fallado). */
function ensureMeta(films) {
  queueMeta(films);
  const keys = films.map((f) => f.k);
  return new Promise((resolve) => {
    const check = () => {
      if (keys.every((k) => metaCache.has(k) || !inflight.has(k))) { metaListeners.delete(check); resolve(); }
    };
    metaListeners.add(check);
    check();
  });
}

function pumpMeta() {
  while (metaRunning < 2 && metaQueue.length) {
    const batch = metaQueue.splice(0, 40);
    metaRunning++;
    const giveUp = (it) => { inflight.delete(it.k); failed.add(it.k); metaProgress.done++; };
    api("/films", { method: "POST", body: { items: batch.map(({ tries, ...it }) => it) } })
      .then(({ metas, pending }) => {
        for (const [k, v] of Object.entries(metas)) {
          metaCache.set(k, v);
          inflight.delete(k);
          metaProgress.done++;
        }
        // se quedaron sin presupuesto o falló Letterboxd: otra vuelta (máx. 3)
        for (const it of batch.filter((x) => pending.includes(x.k))) {
          if (++it.tries < 3) metaQueue.push(it); else giveUp(it);
        }
      })
      .catch(() => batch.forEach(giveUp))
      .finally(() => {
        metaRunning--;
        persistMeta();
        if (!metaQueue.length && !metaRunning) { metaProgress.total = 0; metaProgress.done = 0; }
        metaListeners.forEach((fn) => fn());
        scheduleRender();
        pumpMeta();
      });
  }
}

let renderTimer;
function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    if (!state.room) return;
    renderFilms();
    if ($("#match-dialog").open) renderMatchCard();
  }, 250);
}

// ---------- 📺 dónde ver (JustWatch, España) ----------
const PLATFORMS = [
  { id: "netflix", name: "Netflix", re: /^netflix/i },
  { id: "prime", name: "Prime Video", re: /amazon prime video|^prime video/i },
  { id: "hbo", name: "HBO Max", re: /^(hbo )?max\b|hbo max/i },
  { id: "disney", name: "Disney+", re: /disney/i },
  { id: "movistar", name: "Movistar Plus+", re: /movistar/i },
  { id: "filmin", name: "Filmin", re: /filmin/i },
  { id: "appletv", name: "Apple TV+", re: /apple tv(\+| plus)$/i },
  { id: "skyshowtime", name: "SkyShowtime", re: /sky ?showtime/i },
  { id: "mubi", name: "MUBI", re: /mubi/i },
  { id: "atresplayer", name: "Atresplayer", re: /atresplayer/i },
  { id: "rtve", name: "RTVE Play", re: /rtve/i },
  { id: "flixole", name: "FlixOlé", re: /flixol/i },
];
const WHERE_STORE = "where:v1";
const WHERE_TTL = 12 * 3600e3;
const whereCache = new Map(); // k -> { found, url, offers }
try {
  const saved = JSON.parse(localStorage.getItem(WHERE_STORE) || "{}");
  if (Date.now() - (saved.at || 0) < WHERE_TTL) for (const [k, v] of Object.entries(saved.data || {})) whereCache.set(k, v);
} catch { /* caché corrupta */ }
let saveWhereTimer;
function persistWhere() {
  clearTimeout(saveWhereTimer);
  saveWhereTimer = setTimeout(() => {
    try {
      const prev = JSON.parse(localStorage.getItem(WHERE_STORE) || "{}");
      const at = Date.now() - (prev.at || 0) < WHERE_TTL ? prev.at : Date.now();
      localStorage.setItem(WHERE_STORE, JSON.stringify({ at, data: Object.fromEntries([...whereCache.entries()].slice(-1500)) }));
    } catch { /* lleno */ }
  }, 500);
}

const platformPrefs = () => {
  try { return JSON.parse(localStorage.getItem("platforms") || "null") || { ids: [], free: true, only: true }; }
  catch { return { ids: [], free: true, only: true }; }
};
const platformFilterOn = () => { const p = platformPrefs(); return p.only && p.ids.length > 0; };

const whereInflight = new Set();
const whereFailed = new Set();
let whereQueue = [];
let whereRunning = 0;
const whereListeners = new Set();

function whereItem(f) {
  const m = metaCache.get(f.k);
  return { k: f.k, t: m?.t || null, i: m?.i || null, n: m?.n || f.n, y: m?.y || f.y || null };
}

/** Pide dónde ver las películas que ya tienen ficha (necesitamos su id de TMDB). */
function queueWhere(films) {
  const ready = films.filter((f) => metaCache.get(f.k) && !whereCache.has(f.k) && !whereInflight.has(f.k) && !whereFailed.has(f.k));
  for (const f of ready) { whereInflight.add(f.k); whereQueue.push({ ...whereItem(f), tries: 0 }); }
  pumpWhere();
}

async function ensureWhere(films) {
  await ensureMeta(films);
  queueWhere(films);
  const keys = films.filter((f) => metaCache.get(f.k)).map((f) => f.k);
  return new Promise((resolve) => {
    const check = () => { if (keys.every((k) => !whereInflight.has(k))) { whereListeners.delete(check); resolve(); } };
    whereListeners.add(check);
    check();
  });
}

function pumpWhere() {
  while (whereRunning < 3 && whereQueue.length) {
    const batch = whereQueue.splice(0, 15);
    whereRunning++;
    const giveUp = (it) => { whereInflight.delete(it.k); whereFailed.add(it.k); };
    api("/where", { method: "POST", body: { country: "ES", items: batch.map(({ tries, ...it }) => it) } })
      .then(({ where, pending }) => {
        for (const [k, v] of Object.entries(where)) { whereCache.set(k, v); whereInflight.delete(k); }
        for (const it of batch.filter((x) => pending.includes(x.k))) { if (++it.tries < 5) whereQueue.push(it); else giveUp(it); }
        for (const it of batch) if (!whereCache.has(it.k) && !pending.includes(it.k)) giveUp(it);
      })
      .catch(() => batch.forEach(giveUp))
      .finally(() => {
        whereRunning--;
        persistWhere();
        whereListeners.forEach((fn) => fn());
        scheduleRender();
        pumpWhere();
      });
  }
}

/** Plataformas (de las tuyas) donde está incluida. [] si en ninguna; null si aún no lo sabemos. */
function onMyPlatforms(k) {
  if (!whereCache.has(k)) return metaCache.get(k) === null || whereFailed.has(k) || failed.has(k) ? [] : null;
  const prefs = platformPrefs();
  const w = whereCache.get(k);
  const offers = [...(w.offers?.FLATRATE || []), ...(prefs.free ? [...(w.offers?.FREE || []), ...(w.offers?.ADS || [])] : [])];
  return offers.filter((o) => PLATFORMS.some((p) => prefs.ids.includes(p.id) && p.re.test(o.name)) ||
    (prefs.free && (w.offers?.FREE || []).concat(w.offers?.ADS || []).includes(o)));
}

function providersHtml(k, max = 4) {
  const w = whereCache.get(k);
  if (!w || !w.found) return "";
  const subs = [...(w.offers?.FLATRATE || []), ...(w.offers?.FREE || []), ...(w.offers?.ADS || [])];
  if (!subs.length) return w.offers?.RENT?.length ? `<div class="providers muted small">💶 Alquiler desde ${esc(cheapest(w.offers.RENT) || "")}</div>` : "";
  const mine = new Set((onMyPlatforms(k) || []).map((o) => o.name));
  return `<div class="providers">${subs.slice(0, max).map((o) =>
    `<img src="${esc(o.icon)}" alt="${esc(o.name)}" title="${esc(o.name)}" class="${mine.has(o.name) ? "mine" : ""}" loading="lazy">`).join("")}${subs.length > max ? `<span class="muted small">+${subs.length - max}</span>` : ""}</div>`;
}

function cheapest(list) {
  const priced = list.map((o) => ({ o, v: parseFloat(String(o.price || "").replace(/[^\d,.]/g, "").replace(",", ".")) })).filter((x) => !isNaN(x.v));
  priced.sort((a, b) => a.v - b.v);
  return priced[0]?.o.price || null;
}

function whereSectionHtml(k) {
  const w = whereCache.get(k);
  if (!w) return `<p class="muted small">📺 Buscando dónde verla en España…</p>`;
  if (!w.found || !Object.keys(w.offers || {}).length) return `<p class="muted small">📺 No está en ninguna plataforma en España ahora mismo.</p>`;
  const KIND = { FLATRATE: "Suscripción", FREE: "Gratis", ADS: "Gratis con anuncios", RENT: "Alquiler", BUY: "Compra" };
  const mine = new Set((onMyPlatforms(k) || []).map((o) => o.name));
  return `<div class="where"><h4>📺 Dónde verla en España</h4>` +
    Object.entries(KIND).filter(([kind]) => w.offers[kind]?.length).map(([kind, label]) => `
      <div class="where-row"><span class="where-kind">${label}</span>
        ${w.offers[kind].map((o) => `<a href="${esc(o.url || w.url || "#")}" target="_blank" rel="noopener" class="where-item ${mine.has(o.name) ? "mine" : ""}" title="${esc(o.name)}">
          <img src="${esc(o.icon)}" alt="" loading="lazy"><span>${esc(o.name)}${o.price ? ` · ${esc(o.price)}` : ""}</span></a>`).join("")}
      </div>`).join("") +
    `<p class="muted small attribution">Datos de <a href="${esc(w.url || "https://www.justwatch.com/es")}" target="_blank" rel="noopener">JustWatch</a>${mine.size ? " · ✓ = en vuestras plataformas" : ""}</p></div>`;
}

/** ¿Pasa los filtros de duración, género, nota y plataformas? null = aún no lo sabemos. */
function passesMetaFilters(k) {
  const basic = passesBasicMeta(k);
  if (basic === false || !platformFilterOn()) return basic;
  const on = onMyPlatforms(k);
  if (on === null) return null;
  return on.length > 0 && basic;
}

function passesBasicMeta(k) {
  if (!state.maxRuntime && !state.minRuntime && !state.genre && !state.minRating) return true;
  if (!metaCache.has(k)) return failed.has(k) ? false : null;
  const m = metaCache.get(k);
  if (!m) return false;
  if (state.maxRuntime && !(m.r && m.r <= state.maxRuntime)) return false;
  if (state.minRuntime && !(m.r && m.r >= state.minRuntime)) return false;
  if (state.genre && !(m.g || []).includes(state.genre)) return false;
  if (state.minRating && !(m.rt && m.rt >= state.minRating)) return false;
  return true;
}

// ---------- navegación ----------
function route() {
  const m = location.pathname.match(/^\/r\/([a-z0-9]+)/);
  if (m) openRoom(m[1]);
  else showHome();
}

function showHome() {
  stopPolling();
  state.room = null;
  $("#home").classList.remove("hidden");
  $("#room").classList.add("hidden");
  $("#room-header").classList.add("hidden");
  document.title = "CineMatch · watchlist compartida";
  if (myUsername() && !$("#create-user").value) $("#create-user").value = myUsername();
  const recent = JSON.parse(localStorage.getItem("recentRooms") || "[]");
  $("#recent").innerHTML = recent.length
    ? `<p class="muted small">Tus salas recientes</p>` + recent.map((r) => `<a href="/r/${esc(r.id)}">${esc(r.name)} <span class="muted small">· ${esc(r.id)}</span></a>`).join("")
    : "";
}

async function openRoom(id) {
  $("#home").classList.add("hidden");
  $("#room").classList.remove("hidden");
  $("#room-header").classList.remove("hidden");
  state.me = localStorage.getItem("me:" + id);
  state.ideas = [];
  state.ideasSeen = new Set();
  $("#ideas-grid").innerHTML = "";
  $("#ideas-status").textContent = "";
  try {
    setRoom(await api(`/rooms/${id}`));
    startPolling();
  } catch (e) {
    toast(e.message, true);
    history.replaceState(null, "", "/");
    showHome();
  }
}

function setRoom(room) {
  const prevCount = state.room && state.room.id === room.id ? state.room.members.length : null;
  room.vetoes ||= {};
  room.extras ||= {};
  room.watched ||= [];
  room.history ||= [];
  state.room = room;
  const n = room.members.length;
  if (state.min === null || prevCount !== n) state.min = Math.max(1, n);
  if (state.me && !room.members.some((m) => m.id === state.me)) state.me = null;
  // si ya estoy en la sala con mi usuario, me reconozco solo
  const mine = myUsername() && room.members.find((m) => m.username === myUsername());
  if (!state.me && mine) { state.me = mine.id; localStorage.setItem("me:" + room.id, mine.id); }
  if (state.me && !myUsername()) setMyUsername(memberById(state.me)?.username);

  state.seenIdx = new Map();
  for (const m of room.members) {
    for (const f of m.seen || []) {
      const list = state.seenIdx.get(f.k) || [];
      list.push({ id: m.id, r: f.r, l: f.l });
      state.seenIdx.set(f.k, list);
    }
  }
  rememberRoom(room);
  checkMatches(prevCount === null);
  render();
  autoSync();
}

/** Mantiene los datos frescos sin que nadie tenga que pulsar nada (una persona cada vez). */
async function autoSync() {
  if (state.syncing.size || !state.room) return;
  const now = Date.now();
  const roomId = state.room.id;
  const stale = state.room.members.find((m) => m.username && (!m.seenAt || now - m.seenAt > 12 * 3600e3));
  const old = state.room.members.find((m) => m.source === "letterboxd" && now - (m.syncedAt || 0) > 24 * 3600e3);
  const target = stale || old;
  if (!target) return;
  state.syncing.add(target.id);
  try {
    const path = stale ? `/rooms/${roomId}/members/${target.id}/seen` : `/rooms/${roomId}/members/${target.id}/refresh`;
    const { room } = await api(path, { method: "POST" });
    state.syncing.delete(target.id);
    if (state.room && state.room.id === roomId) setRoom(room);
  } catch {
    // no reintentar en esta sesión
    target.seenAt = now; target.syncedAt = now;
    state.syncing.delete(target.id);
  }
}

/** ¿Hay alguna peli que todos han votado? */
function checkMatches(silent) {
  const n = state.room.members.length;
  if (n < 2) return;
  for (const [k, votes] of Object.entries(state.room.votes)) {
    if (votes.length >= n && !state.matchesShown.has(k)) {
      state.matchesShown.add(k);
      if (silent || state.room.watched.includes(k)) continue;
      const f = aggregate().find((x) => x.k === k);
      if (f) showMatch(f);
    }
  }
}

let pollTimer;
function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    if (document.hidden || !state.room || $("#film-dialog").open) return;
    try {
      const room = await api(`/rooms/${state.room.id}?since=${state.room.updatedAt}`);
      if (!room.unchanged && room.updatedAt !== state.room.updatedAt) setRoom(room);
    } catch { /* silencioso */ }
  }, POLL_MS);
}
function stopPolling() { clearInterval(pollTimer); }

// ---------- cálculo ----------
function aggregate() {
  const map = new Map();
  for (const m of state.room.members) {
    for (const f of m.films) {
      let e = map.get(f.k);
      if (!e) map.set(f.k, (e = { k: f.k, s: f.s, n: f.n, y: f.y, who: [] }));
      if (!e.s && f.s) e.s = f.s;
      e.who.push(m.id);
    }
  }
  // sugerencias añadidas a la sala desde "Ideas"
  for (const x of Object.values(state.room.extras || {})) {
    const e = map.get(x.k);
    if (e) e.extra = x;
    else map.set(x.k, { k: x.k, s: x.s, n: x.n, y: x.y, who: [], extra: x });
  }
  return [...map.values()];
}

function decorate(f) {
  const room = state.room;
  return {
    ...f,
    votes: room.votes[f.k] || [],
    vetoes: room.vetoes[f.k] || [],
    watched: room.watched.includes(f.k),
    seenBy: state.seenIdx.get(f.k) || [],
  };
}

/** Lista según modo, búsqueda y vistas, SIN aplicar los filtros que necesitan fichas. */
function baseList() {
  const q = state.search.trim().toLowerCase();
  let list = aggregate().map(decorate);
  if (state.mode === "common") list = list.filter((f) => f.who.length >= state.min || f.extra);
  if (state.mode === "votes") list = list.filter((f) => f.votes.length);
  if (state.hideWatched) list = list.filter((f) => !f.vetoes.length);
  if (state.hideSeen) list = list.filter((f) => !f.watched && !f.seenBy.length);
  if (q) list = list.filter((f) => f.n.toLowerCase().includes(q) || String(f.y || "").includes(q));
  return list;
}

function sortList(list) {
  const byTitle = (a, b) => a.n.localeCompare(b.n, "es");
  const meta = (f) => metaCache.get(f.k) || {};
  const sorters = {
    match: (a, b) => b.who.length - a.who.length || b.votes.length - a.votes.length || byTitle(a, b),
    votes: (a, b) => b.votes.length - a.votes.length || b.who.length - a.who.length || byTitle(a, b),
    rating: (a, b) => (meta(b).rt || 0) - (meta(a).rt || 0) || byTitle(a, b),
    short: (a, b) => (meta(a).r || 9999) - (meta(b).r || 9999) || byTitle(a, b),
    title: byTitle,
    new: (a, b) => (b.y || 0) - (a.y || 0) || byTitle(a, b),
    old: (a, b) => (a.y || 9999) - (b.y || 9999) || byTitle(a, b),
  };
  return list.sort(sorters[state.sort]);
}

const needsMeta = () => state.maxRuntime || state.minRuntime || state.genre || state.minRating || state.sort === "rating" || state.sort === "short" || platformFilterOn();

// ---------- render ----------
function render() {
  const room = state.room;
  const n = room.members.length;
  document.title = `${room.name} · CineMatch`;
  $("#room-name").textContent = room.name;
  $("#member-count").textContent = n ? `(${n})` : "";
  $("#room").classList.toggle("has-members", n > 0);

  $("#member-list").innerHTML = room.members.map((m) => `
    <li class="member">
      ${avatarHtml(m)}
      <div class="info">
        <b>${esc(m.name)}${m.id === state.me ? " <span class='muted small'>(tú)</span>" : ""}</b>
        <span>${m.films.length} en watchlist${m.truncated ? " (parcial)" : ""} · ${m.source === "csv" ? "CSV" : "@" + esc(m.username)}</span>
        <span>${state.syncing.has(m.id) ? "sincronizando vistas…" : m.seen ? `${m.seen.length} vistas${m.seenComplete ? "" : " recientes"}` : m.username ? "vistas pendientes" : ""}</span>
      </div>
      ${m.source === "letterboxd" ? `<button data-refresh="${m.id}" title="Actualizar desde Letterboxd">⟳</button>` : ""}
      <button data-remove="${m.id}" title="Quitar">✕</button>
    </li>`).join("") || `<li class="muted small">Aún no hay nadie. Añade tu usuario de Letterboxd y comparte el enlace de la sala.</li>`;

  $("#whoami").innerHTML = `<option value="">— elige —</option>` +
    room.members.map((m) => `<option value="${m.id}" ${m.id === state.me ? "selected" : ""}>${esc(m.name)}</option>`).join("");

  renderAffinity();
  renderHistory();
  renderJoinBanner();
  const url = location.origin + "/r/" + room.id;
  $("#wa-btn").href = "https://wa.me/?text=" + encodeURIComponent(`🎬 ¿Qué vemos? Únete a «${room.name}» y pon tu Letterboxd: ${url}`);

  $("#min-select").innerHTML = Array.from({ length: Math.max(n, 1) }, (_, i) => i + 1).reverse()
    .map((v) => `<option value="${v}" ${v === state.min ? "selected" : ""}>${v === n && n > 1 ? `Todos (${v})` : `${v} de ${n || 1}`}</option>`).join("");
  $(".min-label").classList.toggle("hidden", state.mode !== "common" || n < 2);
  document.querySelectorAll("#mode-seg button").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.mode));
  $("#ideas").classList.toggle("hidden", state.mode !== "ideas");
  $("#foryou").classList.toggle("hidden", state.mode !== "foryou");

  renderFilms();
}

function renderAffinity() {
  const ms = state.room.members.filter((m) => m.films.length || m.seen?.length);
  if (ms.length < 2) { $("#affinity").innerHTML = ""; return; }
  const ratings = new Map(ms.map((m) => [m.id, new Map((m.seen || []).filter((f) => f.r).map((f) => [f.k, f]))]));
  const pairs = [];
  for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
    const a = ms[i], b = ms[j];
    const wa = new Set(a.films.map((f) => f.k));
    const common = b.films.filter((f) => wa.has(f.k)).length;
    // compatibilidad de gustos: diferencia media de nota en las que han puntuado los dos
    const ra = ratings.get(a.id), rb = ratings.get(b.id);
    let sum = 0, n = 0, worst = null, best = null;
    for (const [k, fa] of ra) {
      const fb = rb.get(k);
      if (!fb) continue;
      const diff = Math.abs(fa.r - fb.r);
      sum += diff; n++;
      if (!worst || diff > worst.diff) worst = { f: fa, diff, ra: fa.r, rb: fb.r };
      if (fa.r + fb.r >= 8 && (!best || fa.r + fb.r > best.sum)) best = { f: fa, sum: fa.r + fb.r };
    }
    const compat = n >= 5 ? Math.max(0, Math.round(100 - (sum / n) * 25)) : null;
    pairs.push({ a, b, common, compat, n, worst, best });
  }
  pairs.sort((x, y) => (y.compat ?? -1) - (x.compat ?? -1) || y.common - x.common);
  $("#affinity").innerHTML = `<h4>Afinidad por parejas</h4>` + pairs.slice(0, 12).map((p) => `
    <div class="pair">
      <div class="pair-head"><span>${esc(p.a.name)} & ${esc(p.b.name)}</span>
        <span>${p.compat !== null ? `<b title="Compatibilidad de gustos según sus notas en ${p.n} películas">🎯 ${p.compat}%</b> · ` : ""}<span class="muted" title="Películas en común en la watchlist">${p.common} en común</span></span></div>
      ${p.worst && p.worst.diff >= 2 ? `<div class="muted small">⚔️ Os divide: ${esc(p.worst.f.n)} (${stars(p.worst.ra)} vs ${stars(p.worst.rb)})</div>` : ""}
      ${p.best ? `<div class="muted small">🤝 Os une: ${esc(p.best.f.n)}</div>` : ""}
    </div>`).join("") +
    (pairs.some((p) => p.compat !== null) ? "" : `<p class="muted small">La compatibilidad de gustos aparece cuando se sincronizan las notas de Letterboxd.</p>`);
}

function renderHistory() {
  const h = state.room.history || [];
  $("#history").innerHTML = h.length ? `<h4>🍿 Habéis visto</h4>` + h.slice(0, 8).map((x) => `
    <div class="pair"><a href="${filmUrl(x)}" target="_blank" rel="noopener">${esc(x.n)}</a>
      <span class="muted small">${new Date(x.at).toLocaleDateString("es", { day: "numeric", month: "short" })}</span></div>`).join("") : "";
}

function renderJoinBanner() {
  const room = state.room;
  const u = myUsername();
  const isMember = state.me || (u && room.members.some((m) => m.username === u));
  const b = $("#join-banner");
  b.classList.remove("nudge");
  if (isMember) {
    // ya estás: si solo tenemos tus vistas recientes (RSS), te sugerimos el historial completo
    const me = memberById(state.me);
    const partial = me && me.seenSource !== "zip" && me.seenSource !== "films" && localStorage.getItem("nudgeZip") !== "no";
    b.classList.toggle("hidden", !partial);
    if (partial) {
      b.classList.add("nudge");
      b.innerHTML = `📦 Letterboxd solo deja leer tus últimas vistas. Importa tu <b>export ZIP</b> (Settings → Data) para que "Para ti", la compatibilidad y el filtro de vistas sean completos.
        <button class="btn small" id="open-zip">Importar</button> <button class="btn ghost small" id="hide-nudge">Ahora no</button>`;
    }
    return;
  }
  b.classList.remove("hidden");
  b.innerHTML = u
    ? `👋 ¿Eres <b>@${esc(u)}</b>? <button class="btn primary small" id="add-me">Añadirme</button>`
    : room.members.length
      ? `👋 ¿Te unes? Escribe tu usuario de Letterboxd aquí abajo. Si ya estás, elige quién eres más abajo.`
      : `👋 Empieza añadiendo tu usuario de Letterboxd.`;
}

function updateGenreOptions(films) {
  const genres = new Set();
  for (const f of films) for (const g of metaCache.get(f.k)?.g || []) genres.add(g);
  if (state.genre) genres.add(state.genre);
  const sorted = [...genres].sort((a, b) => genreEs(a).localeCompare(genreEs(b), "es"));
  const html = `<option value="">Todos</option>` + sorted.map((g) => `<option value="${esc(g)}" ${g === state.genre ? "selected" : ""}>${esc(genreEs(g))}</option>`).join("");
  if ($("#genre").innerHTML !== html) $("#genre").innerHTML = html;
}

function factsHtml(k) {
  const m = metaCache.get(k);
  if (!m) return "";
  const bits = [];
  if (m.r) bits.push(fmtRuntime(m.r));
  if (m.rt) bits.push(`★ ${m.rt.toFixed(1)}`);
  return bits.length ? `<div class="facts">${bits.join(" · ")}</div>` : "";
}

function seenHtml(f) {
  const by = f.seenBy || state.seenIdx.get(f.k) || [];
  if (!by.length) return "";
  const parts = by.slice(0, 3).map((x) => `${esc(memberName(x.id) || "?")}${x.r ? " " + stars(x.r) : ""}${x.l ? " ❤" : ""}`);
  return `<div class="seen" title="Ya la ha visto">👁 ${parts.join(" · ")}${by.length > 3 ? ` +${by.length - 3}` : ""}</div>`;
}

function cardHtml(f, n, extraBody = "") {
  const voted = state.me && f.votes?.includes(state.me);
  const vetoed = state.me && f.vetoes?.includes(state.me);
  const all = n > 1 && f.who.length === n;
  return `
    <article class="card ${f.watched ? "watched" : ""}" data-k="${esc(f.k)}">
      <div class="poster" data-open="${esc(f.k)}">
        <div class="ph">${esc(f.n)}</div>
        <img loading="lazy" src="${esc(posterUrl(f))}" alt="${esc(f.n)}" onerror="this.remove()" onload="this.previousElementSibling && this.previousElementSibling.remove()">
        ${n > 1 && f.who.length ? `<span class="badge ${all ? "all" : ""}">${f.who.length}/${n}</span>` : ""}
        ${f.extra ? `<span class="tag">💡 sugerida</span>` : ""}
        <div class="actions">
          <a href="${filmUrl(f)}" target="_blank" rel="noopener" title="Ver en Letterboxd">↗</a>
          ${f.votes ? `<button data-veto="${esc(f.k)}" title="${vetoed ? "Quitar veto" : "Vetar (no me apetece)"}">${vetoed ? "↺" : "👎"}</button>
          <button data-watched="${esc(f.k)}" title="${f.watched ? "Desmarcar" : "Marcar como vista por el grupo"}">${f.watched ? "↺" : "✓"}</button>` : ""}
        </div>
      </div>
      <div class="title">${esc(f.n)} ${f.y ? `<small>${f.y}</small>` : ""}</div>
      ${factsHtml(f.k)}
      ${providersHtml(f.k)}
      ${seenHtml(f)}
      ${extraBody}
      <div class="meta">
        <div class="who">${f.who.map(memberById).filter(Boolean).map((m) => avatarHtml(m, true)).join("")}</div>
        ${f.votes ? `<button class="vote ${voted ? "on" : ""}" data-vote="${esc(f.k)}" title="${f.votes.map(memberName).filter(Boolean).join(", ") || "Votar"}">★ ${f.votes.length || ""}</button>` : ""}
      </div>
    </article>`;
}

function renderFilms() {
  const room = state.room;
  const n = room.members.length;
  const ideasMode = state.mode === "ideas" || state.mode === "foryou";

  if (!n) {
    $("#summary").innerHTML = "";
    $("#grid").innerHTML = "";
    $("#meta-status").classList.add("hidden");
    $("#empty").classList.remove("hidden");
    $("#empty").innerHTML = "👋 Añade al menos un perfil de Letterboxd para empezar.<br>Cuantas más personas, más interesante.";
    return;
  }

  let base = sortList(baseList());
  if (needsMeta() && !ideasMode) queueMeta(base);
  else if (!ideasMode) queueMeta(base.slice(0, 120)); // para mostrar duración y nota en lo visible
  // dónde ver: todas si filtramos por plataformas; si no, lo primero que se ve
  if (!ideasMode) queueWhere(platformFilterOn() ? base : base.slice(0, 60));
  updateGenreOptions(base);

  let unknown = 0;
  const list = base.filter((f) => {
    const ok = passesMetaFilters(f.k);
    if (ok === null) unknown++;
    return ok === true;
  });
  state.pickPool = list;

  const total = aggregate().filter((f) => f.who.length);
  const allCommon = n > 1 ? total.filter((f) => f.who.length === n).length : total.length;
  $("#summary").innerHTML = n > 1
    ? `<b>${allCommon}</b> películas en la watchlist de todos · <b>${total.length}</b> distintas en total` + (ideasMode ? "" : ` · mostrando <b>${list.length}</b>`)
    : `Mostrando <b>${list.length}</b> películas. Añade a más gente para ver coincidencias.`;

  const busy = (metaProgress.total > 0 && metaProgress.done < metaProgress.total) || whereInflight.size > 0;
  $("#meta-status").classList.toggle("hidden", !(unknown && busy) || ideasMode);
  $("#meta-status").textContent = platformFilterOn()
    ? `Comprobando duración, géneros y plataformas… (${list.length} encontradas)`
    : `Comprobando duración y géneros… ${metaProgress.done}/${metaProgress.total}`;

  if (ideasMode) {
    $("#grid").innerHTML = "";
    $("#empty").classList.add("hidden");
    if (state.mode === "ideas") renderIdeas(); else renderForYou();
    return;
  }

  $("#empty").classList.toggle("hidden", list.length > 0 || (unknown > 0 && busy));
  if (!list.length) {
    $("#empty").innerHTML = state.mode === "votes" ? "Nadie ha votado todavía. Pulsa ★ en las películas que os apetezcan."
      : `No hay películas con estos filtros. <br><br><button class="btn accent" id="go-ideas">💡 Ver ideas para el grupo</button>`;
  }

  $("#grid").innerHTML = list.slice(0, GRID_LIMIT).map((f) => cardHtml(f, n)).join("") +
    (list.length > GRID_LIMIT ? `<p class="muted">…y ${list.length - GRID_LIMIT} más. Usa el buscador o los filtros.</p>` : "");
}

// ---------- ideas: cuando no hay (suficiente) en común ----------
function renderIdeas() {
  const n = state.room.members.length;
  const inRoom = new Map(aggregate().map((f) => [f.k, f]));
  const shown = state.ideas.filter((i) => passesMetaFilters(i.k) !== false);
  $("#ideas-grid").innerHTML = shown.map((idea) => {
    const f = { ...(inRoom.get(idea.k) || { k: idea.k, s: idea.s, n: idea.n, y: idea.y, who: [] }), s: idea.s || inRoom.get(idea.k)?.s };
    const added = !!state.room.extras[idea.k];
    const body = `<p class="reason">${esc(idea.why)}</p>
      <button class="btn small ${added ? "" : "primary"}" data-extra="${esc(idea.k)}">${added ? "✓ En la sala" : "➕ Añadir a la sala"}</button>`;
    return cardHtml(decorate(f), n, body);
  }).join("");
}

// ---------- 🎁 Para ti: lo que tus amigos puntuaron alto y tú no has visto ----------
function recommendationsFor(meId) {
  const room = state.room;
  const me = memberById(meId);
  const mySeen = new Set((me.seen || []).map((f) => f.k));
  const myWatch = new Set(me.films.map((f) => f.k));
  const myVetoes = new Set(Object.entries(room.vetoes).filter(([, v]) => v.includes(meId)).map(([k]) => k));
  const info = new Map();
  for (const m of room.members) for (const f of m.seen || []) if (!info.has(f.k)) info.set(f.k, f);
  const out = [];
  for (const [k, by] of state.seenIdx) {
    if (mySeen.has(k) || myVetoes.has(k) || room.watched.includes(k)) continue;
    const fans = by.filter((x) => x.id !== meId && ((x.r && x.r >= 4) || (x.l && !x.r)));
    if (!fans.length) continue;
    const avg = fans.reduce((a, x) => a + (x.r || 4), 0) / fans.length;
    const f = info.get(k);
    out.push({
      k, s: f.s, n: f.n, y: f.y, fans, inWatchlist: myWatch.has(k),
      score: avg + (fans.length - 1) * 0.5 + (myWatch.has(k) ? 1.5 : 0) + fans.filter((x) => x.l).length * 0.2,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Lo que yo puntué alto y que un amigo tiene en su watchlist sin ver: para "empujarle". */
function pushesFrom(meId) {
  const me = memberById(meId);
  const loved = (me.seen || []).filter((f) => (f.r && f.r >= 4) || f.l);
  return state.room.members.filter((m) => m.id !== meId).map((friend) => {
    const seen = new Set((friend.seen || []).map((f) => f.k));
    const watch = new Set(friend.films.map((f) => f.k));
    const films = loved.filter((f) => watch.has(f.k) && !seen.has(f.k)).sort((a, b) => (b.r || 4) - (a.r || 4)).slice(0, 6);
    return { friend, films };
  }).filter((x) => x.films.length);
}

function fanLine(fans) {
  return fans.map((x) => `${esc(memberName(x.id))} ${x.r ? stars(x.r) : ""}${x.l ? " ❤" : ""}`).join(" · ");
}

function renderForYou() {
  const box = $("#foryou");
  const n = state.room.members.length;
  if (!state.me) {
    box.innerHTML = `<p>Elige quién eres (panel de la izquierda) para ver qué te recomiendan tus amigos.</p>`;
    return;
  }
  const anySeen = state.room.members.some((m) => m.id !== state.me && m.seen?.length);
  if (!anySeen) {
    box.innerHTML = `<p class="muted">Aquí saldrá lo que tus amigos han visto y puntuado alto en Letterboxd y tú aún no.
      Las vistas se sincronizan solas al entrar en la sala; para el historial completo, cada uno puede importar su export ZIP (panel de la izquierda).</p>`;
    return;
  }
  const recs = recommendationsFor(state.me);
  const pass = (r) => passesMetaFilters(r.k) !== false;
  const inWl = recs.filter((r) => r.inWatchlist && pass(r)).slice(0, 18);
  const discover = recs.filter((r) => !r.inWatchlist && pass(r)).slice(0, 24);
  queueMeta([...inWl, ...discover]);
  queueWhere([...inWl, ...discover]);
  state.forYou = [...inWl, ...discover].map((r) => ({ ...r, why: `Recomendada por ${r.fans.map((x) => memberName(x.id)).join(", ")}` }));
  // la línea "👁 quién la vio y su nota" ya explica por qué se recomienda
  const cards = (list) => list.map((r) => cardHtml(decorate(aggregate().find((f) => f.k === r.k) || { k: r.k, s: r.s, n: r.n, y: r.y, who: [] }), n)).join("");
  const pushes = pushesFrom(state.me);
  box.innerHTML = `
    ${inWl.length ? `<h3 class="section">📌 Ya la tenías apuntada y a tus amigos les encantó</h3><div class="grid">${cards(inWl)}</div>` : ""}
    ${discover.length ? `<h3 class="section">✨ Descubre: lo mejor que han visto tus amigos</h3><div class="grid">${cards(discover)}</div>` : ""}
    ${!inWl.length && !discover.length ? `<p class="muted">Nada nuevo con estos filtros. ¡Ya has visto todo lo que les gusta!</p>` : ""}
    ${pushes.length ? `<h3 class="section">📤 Para recomendar a tus amigos</h3>
      <p class="muted small">Te encantaron, las tienen en su watchlist y aún no las han visto. Mándaselas:</p>
      ${pushes.map(({ friend, films }) => `<div class="push"><b>${esc(friend.name)}</b>${films.map((f) =>
        `<button class="pill share" data-share="${esc(f.k)}" data-to="${esc(friend.name)}" data-r="${f.r || ""}">${esc(f.n)} ${f.r ? stars(f.r) : "❤"} 📤</button>`).join("")}</div>`).join("")}` : ""}`;
}

// ---------- compartir una recomendación ----------
async function shareFilm(f, { to = "", rating = null } = {}) {
  const meta = metaCache.get(f.k);
  const url = filmUrl({ ...f, s: f.s || meta?.s });
  const me = memberName(state.me);
  const text = `🎬 ${to ? to + ", te" : "Te"} recomiendo «${f.n}»${f.y ? ` (${f.y})` : ""}${rating ? ` — le di ${stars(rating)}` : ""}${meta?.r ? ` · ${fmtRuntime(meta.r)}` : ""}\n${url}${me ? `\n— ${me}, vía CineMatch` : ""}`;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try { await navigator.share({ text }); return; } catch { return; }
  }
  window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
}

function pickSeeds(perMember) {
  const multi = new Set(aggregate().filter((f) => f.who.length > 1).map((f) => f.k));
  const watched = new Set(state.room.watched);
  const seeds = [];
  for (const m of state.room.members) {
    const pool = m.films.filter((f) => !watched.has(f.k)).sort(() => Math.random() - 0.5);
    pool.sort((a, b) => (multi.has(b.k) ? 1 : 0) - (multi.has(a.k) ? 1 : 0));
    for (const f of pool.slice(0, perMember)) seeds.push({ ...f, owner: m.id });
  }
  return seeds;
}

async function similarIdeas() {
  const room = state.room;
  const members = room.members.filter((m) => m.films.length);
  if (!members.length) return toast("Primero añade a alguien a la sala.", true);
  const status = $("#ideas-status");
  status.textContent = "Buscando películas parecidas a lo que cada uno quiere ver…";

  const perMember = Math.max(4, Math.floor(40 / members.length));
  const seeds = pickSeeds(perMember);
  await ensureMeta(seeds);

  const owners = new Map(); // k -> Set(memberId) que la tienen en su watchlist
  for (const m of members) for (const f of m.films) (owners.get(f.k) || owners.set(f.k, new Set()).get(f.k)).add(m.id);
  const blocked = new Set([...room.watched, ...Object.keys(room.vetoes), ...(state.hideSeen ? state.seenIdx.keys() : [])]);

  const cands = new Map();
  for (const seed of seeds) {
    const meta = metaCache.get(seed.k);
    for (const sim of meta?.sim || []) {
      const k = filmKey(sim.n, sim.y);
      if (blocked.has(k) || state.ideasSeen.has(k)) continue;
      let c = cands.get(k);
      if (!c) cands.set(k, (c = { k, s: sim.s, n: sim.n, y: sim.y, fans: new Set(), from: [] }));
      c.fans.add(seed.owner);
      if (c.from.length < 3 && !c.from.some((x) => x.k === seed.k)) c.from.push(seed);
    }
  }
  // las que ya están en la lista de todos no son ideas nuevas: ya salen en "En común"
  for (const [k, c] of cands) if ((owners.get(k)?.size || 0) >= members.length) cands.delete(k);
  // quien ya la tiene en su watchlist también cuenta como "le encaja"
  for (const c of cands.values()) {
    c.has = owners.get(c.k) || new Set();
    c.score = new Set([...c.fans, ...c.has]).size * 10 + c.from.length + c.has.size * 3;
  }
  let ranked = [...cands.values()].sort((a, b) => b.score - a.score).slice(0, 30);
  if (!ranked.length) { status.textContent = "No he encontrado nada parecido. Prueba otra vez o con la IA."; return; }

  status.textContent = "Comprobando duración y nota de las candidatas…";
  await ensureMeta(ranked);
  if (platformFilterOn()) { status.textContent = "Mirando en qué plataformas están…"; await ensureWhere(ranked); }
  else queueWhere(ranked);
  ranked = ranked.filter((c) => passesMetaFilters(c.k) === true).slice(0, 12);

  state.ideas = ranked.map((c) => {
    const parts = c.from.map((f) => `${f.n} (${memberName(f.owner)})`);
    const has = [...c.has].map(memberName).filter(Boolean);
    let why = parts.length ? `Parecida a ${parts.join(", ")}.` : "";
    if (has.length) why += ` Ya está en la watchlist de ${has.join(", ")}.`;
    return { k: c.k, s: metaCache.get(c.k)?.s || c.s, n: c.n, y: c.y, why: why.trim() };
  });
  state.ideas.forEach((i) => state.ideasSeen.add(i.k));
  status.textContent = state.ideas.length
    ? "Ideas basadas en las «películas similares» de Letterboxd. Pulsa otra vez para otra tanda."
    : "Ninguna candidata pasa los filtros de duración/género/nota. Prueba a relajarlos o pulsa otra vez.";
  renderIdeas();
}

async function aiIdeas() {
  const status = $("#ideas-status");
  status.textContent = "La IA está pensando (puede tardar unos segundos)…";
  try {
    const { recs } = await api(`/rooms/${state.room.id}/ai`, {
      method: "POST",
      body: {
        mood: $("#mood").value,
        minRuntime: state.minRuntime,
        maxRuntime: state.maxRuntime,
        exclude: state.ideas.map((i) => i.n + (i.y ? ` (${i.y})` : "")),
      },
    });
    const items = recs.map((r) => ({ k: filmKey(r.title, r.year), n: r.title, y: r.year, why: r.reason }));
    status.textContent = "Comprobando que existen en Letterboxd…";
    await ensureMeta(items);
    if (platformFilterOn()) await ensureWhere(items); else queueWhere(items);
    // Solo las que existen de verdad (la IA a veces se inventa cosas) y pasan los filtros
    const ok = items.filter((i) => metaCache.get(i.k) && passesMetaFilters(i.k) === true && !(state.hideSeen && state.seenIdx.has(i.k)));
    state.ideas = ok.map((i) => ({ ...i, s: metaCache.get(i.k).s, n: metaCache.get(i.k).n || i.n }));
    state.ideas.forEach((i) => state.ideasSeen.add(i.k));
    const dropped = items.length - ok.length;
    status.textContent = ok.length
      ? `✨ Ideas de la IA${dropped ? ` (${dropped} descartadas por no existir o no cumplir los filtros)` : ""}. Pulsa otra vez para más.`
      : "La IA no ha dado ninguna que cumpla los filtros. Prueba otra vez o relaja la duración.";
    renderIdeas();
  } catch (e) {
    status.textContent = e.message;
  }
}

// ---------- ficha de película ----------
async function openFilm(k, kicker = "", again = false) {
  const idea = [...state.ideas, ...(state.forYou || [])].find((i) => i.k === k);
  const base = findFilm(k);
  if (!base) return;
  const f = decorate(base);
  const d = $("#film-dialog");
  $("#fd-kicker").textContent = kicker;
  $("#fd-title").textContent = f.n + (f.y ? ` (${f.y})` : "");
  $("#fd-poster").src = posterUrl(f);
  $("#fd-similar").innerHTML = "";
  $("#fd-title").dataset.k = k;
  const fill = () => {
    $("#fd-where").innerHTML = metaCache.get(k) === null ? "" : whereSectionHtml(k);
    const m = metaCache.get(k);
    const bits = [];
    if (m?.d?.length) bits.push("Dirigida por " + m.d.join(", "));
    if (m?.r) bits.push(fmtRuntime(m.r));
    if (m?.rt) bits.push(`★ ${m.rt.toFixed(2)} en Letterboxd`);
    $("#fd-meta").innerHTML = (bits.length ? esc(bits.join(" · ")) : metaCache.has(k) ? "" : "Cargando ficha…") +
      (m?.g?.length ? "<br>" + m.g.map((g) => `<span class="pill">${esc(genreEs(g))}</span>`).join("") : "");
    const who = f.who.map(memberName).filter(Boolean);
    const votes = f.votes.map(memberName).filter(Boolean);
    const vetoes = f.vetoes.map(memberName).filter(Boolean);
    $("#fd-who").innerHTML = [
      who.length ? `👀 La quieren ver: <b>${esc(who.join(", "))}</b>` : idea ? `💡 ${esc(idea.why)}` : "",
      votes.length ? `★ Votos: ${esc(votes.join(", "))}` : "",
      vetoes.length ? `👎 Vetada por: ${esc(vetoes.join(", "))}` : "",
      f.seenBy.length ? `👁 Ya la ${f.seenBy.length > 1 ? "han" : "ha"} visto: ${fanLine(f.seenBy)}` : "",
      f.watched ? "✓ Ya la habéis visto" : "",
    ].filter(Boolean).join("<br>");
    const voted = state.me && f.votes.includes(state.me);
    $("#fd-actions").innerHTML = `
      <a class="btn ghost" href="${filmUrl({ ...f, s: m?.s || f.s })}" target="_blank" rel="noopener">Ver en Letterboxd ↗</a>
      <button class="btn ${voted ? "" : "primary"}" data-vote="${esc(k)}">${voted ? "Quitar voto" : "★ Votar"}</button>
      <button class="btn" data-veto="${esc(k)}">👎 Vetar</button>
      <button class="btn" data-share="${esc(k)}">📤 Recomendar</button>
      ${f.watched ? "" : `<button class="btn" data-watched="${esc(k)}" title="Marcarla como vista por el grupo y guardarla en el historial">🍿 La vemos</button>`}
      ${again ? `<button class="btn accent" id="fd-again">🎲 Otra</button>` : ""}`;
    const sims = m?.sim || [];
    if (sims.length) {
      const owners = new Map(aggregate().map((x) => [x.k, x.who]));
      $("#fd-similar").innerHTML = `<h4>Parecidas</h4><div class="sim-list">` + sims.map((s) => {
        const sk = filmKey(s.n, s.y);
        const who = (owners.get(sk) || []).map(memberName).filter(Boolean);
        return `<a href="https://letterboxd.com/film/${esc(s.s)}/" target="_blank" rel="noopener" class="sim">
          <div class="poster"><div class="ph">${esc(s.n)}</div><img loading="lazy" src="/api/poster?slug=${encodeURIComponent(s.s)}" alt="" onerror="this.remove()" onload="this.previousElementSibling && this.previousElementSibling.remove()"></div>
          <span>${esc(s.n)}</span>${who.length ? `<br><span class="pill green">👀 ${esc(who.join(", "))}</span>` : ""}</a>`;
      }).join("") + `</div>`;
    }
  };
  fill();
  if (!d.open) d.showModal();
  if (!metaCache.has(k)) { await ensureMeta([f]); if (d.open) fill(); }
  if (!whereCache.has(k)) { await ensureWhere([f]); if (d.open && $("#fd-title").dataset.k === k) fill(); }
}

// ---------- acciones ----------
async function withBusy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Cargando…";
  try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; btn.textContent = label; }
}

$("#create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withBusy(e.submitter || $("#create-form button"), async () => {
    const user = $("#create-user").value.trim();
    const room = await api("/rooms", { method: "POST", body: { name: $("#create-name").value } });
    if (user) {
      // te añadimos directamente: un paso menos
      try {
        const { member } = await api(`/rooms/${room.id}/members`, { method: "POST", body: { input: user } });
        setMyUsername(member.username);
        localStorage.setItem("me:" + room.id, member.id);
      } catch (err) { toast(err.message, true); }
    }
    history.pushState(null, "", `/r/${room.id}`);
    route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
});

$("#join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#join-code").value.trim();
  const id = (v.match(/\/r\/([a-z0-9]+)/i)?.[1] || v).toLowerCase();
  history.pushState(null, "", `/r/${id}`);
  route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
});

async function addMember(input) {
  const { room, member } = await api(`/rooms/${state.room.id}/members`, { method: "POST", body: { input } });
  // la primera persona que añades sin haber elegido quién eres, eres tú
  if (!state.me && (!myUsername() || myUsername() === member.username)) {
    state.me = member.id;
    localStorage.setItem("me:" + room.id, member.id);
    setMyUsername(member.username);
  }
  setRoom(room);
  toast(`${member.name}: ${member.films.length} películas en su watchlist. Sincronizando lo que ha visto…`);
}

$("#join-banner").addEventListener("click", (e) => {
  const btn = e.target.closest("#add-me");
  if (btn) withBusy(btn, () => addMember(myUsername()));
  if (e.target.closest("#open-zip")) { $("details.csv").open = true; $("#csv-file").click(); }
  if (e.target.closest("#hide-nudge")) { localStorage.setItem("nudgeZip", "no"); render(); }
});

$("#add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withBusy($("#add-btn"), async () => {
    await addMember($("#add-input").value);
    $("#add-input").value = "";
  });
});

$("#csv-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = $("#csv-file").files[0];
  if (!file) return;
  await withBusy(e.submitter || $("#csv-form button"), async () => {
    const isZip = /\.zip$/i.test(file.name) || file.type.includes("zip");
    const body = isZip ? await readLetterboxdExport(file) : { csv: await file.text() };
    body.name = $("#csv-name").value.trim() || body.name || "";
    if (!body.username && !body.name) throw new Error("Escribe tu nombre para importar el CSV.");
    const { room, member } = await api(`/rooms/${state.room.id}/members/csv`, { method: "POST", body });
    $("#csv-form").reset();
    if (!state.me) { state.me = member.id; localStorage.setItem("me:" + room.id, member.id); setMyUsername(member.username); }
    setRoom(room);
    toast(`${member.name}: ${member.films.length} en watchlist${member.seen ? ` y ${member.seen.length} vistas con sus notas` : ""} importadas`);
  });
});

$("#member-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const rid = state.room.id;
  if (btn.dataset.remove) {
    if (!confirm(`¿Quitar a ${memberName(btn.dataset.remove)} de la sala?`)) return;
    try { setRoom((await api(`/rooms/${rid}/members/${btn.dataset.remove}`, { method: "DELETE" })).room); } catch (err) { toast(err.message, true); }
  }
  if (btn.dataset.refresh) {
    btn.textContent = "…";
    try {
      const { room, member } = await api(`/rooms/${rid}/members/${btn.dataset.refresh}/refresh`, { method: "POST" });
      setRoom(room);
      toast(`${member.name} actualizado: ${member.films.length} películas`);
    } catch (err) { toast(err.message, true); btn.textContent = "⟳"; }
  }
});

$("#whoami").addEventListener("change", (e) => {
  state.me = e.target.value || null;
  if (state.me) localStorage.setItem("me:" + state.room.id, state.me); else localStorage.removeItem("me:" + state.room.id);
  render();
});

/** Busca una película por clave en la sala, las ideas, "para ti" o lo visto. */
function findFilm(k) {
  const inRoom = aggregate().find((f) => f.k === k);
  if (inRoom) return inRoom;
  const x = [...state.ideas, ...(state.forYou || [])].find((i) => i.k === k);
  if (x) return { k, s: x.s, n: x.n, y: x.y, who: [] };
  for (const m of state.room.members) {
    const f = (m.seen || []).find((v) => v.k === k);
    if (f) return { k, s: f.s, n: f.n, y: f.y, who: [] };
  }
  const meta = metaCache.get(k);
  return meta ? { k, s: meta.s, n: meta.n, y: meta.y, who: [] } : null;
}

async function filmAction(btn) {
  const rid = state.room.id;
  const needMe = () => {
    if (state.me) return true;
    toast("Primero elige quién eres (panel de la izquierda).", true);
    $("#whoami").focus();
    return false;
  };
  try {
    if (btn.dataset.vote) {
      if (!needMe()) return;
      setRoom((await api(`/rooms/${rid}/votes`, { method: "POST", body: { film: btn.dataset.vote, voter: state.me } })).room);
    } else if (btn.dataset.veto) {
      if (!needMe()) return;
      setRoom((await api(`/rooms/${rid}/vetoes`, { method: "POST", body: { film: btn.dataset.veto, voter: state.me } })).room);
    } else if (btn.dataset.watched) {
      const f = findFilm(btn.dataset.watched);
      const info = f && { n: f.n, y: f.y, s: f.s || metaCache.get(f.k)?.s };
      const wasWatched = state.room.watched.includes(btn.dataset.watched);
      setRoom((await api(`/rooms/${rid}/watched`, { method: "POST", body: { film: btn.dataset.watched, info } })).room);
      if (!wasWatched && f) toast(`🍿 ¡A disfrutar de «${f.n}»! Luego registradla en Letterboxd.`);
    } else if (btn.dataset.share) {
      const f = findFilm(btn.dataset.share);
      const mine = memberById(state.me)?.seen?.find((x) => x.k === btn.dataset.share);
      if (f) await shareFilm(f, { to: btn.dataset.to || "", rating: Number(btn.dataset.r) || mine?.r || null });
      return true;
    } else if (btn.dataset.extra) {
      const idea = [...state.ideas, ...(state.forYou || [])].find((i) => i.k === btn.dataset.extra);
      if (!idea) return;
      setRoom((await api(`/rooms/${rid}/extras`, { method: "POST", body: { film: idea, by: state.me } })).room);
    } else return false;
    return true;
  } catch (err) { toast(err.message, true); return true; }
}

for (const sel of ["#grid", "#ideas-grid", "#foryou"]) {
  $(sel).addEventListener("click", async (e) => {
    const btn = e.target.closest("button");
    if (btn) { await filmAction(btn); return; }
    const poster = e.target.closest("[data-open]");
    if (poster && !e.target.closest("a")) openFilm(poster.dataset.open);
  });
}

$("#film-dialog").addEventListener("click", async (e) => {
  const d = $("#film-dialog");
  if (e.target === d) return d.close(); // clic fuera
  if (e.target.closest("#film-close")) return d.close();
  if (e.target.closest("#fd-again")) return pickRandom();
  const btn = e.target.closest("button");
  if (btn && (await filmAction(btn)) && !btn.dataset.share) d.close();
});

$("#empty").addEventListener("click", (e) => {
  if (e.target.closest("#go-ideas")) { state.mode = "ideas"; render(); }
});

$("#mode-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.mode = b.dataset.mode;
  render();
});
const onFilter = (sel, key, num = false) => $(sel).addEventListener("change", (e) => {
  state[key] = num ? Number(e.target.value) : e.target.value;
  renderFilms();
});
onFilter("#min-select", "min", true);
onFilter("#max-runtime", "maxRuntime", true);
onFilter("#min-runtime", "minRuntime", true);
onFilter("#genre", "genre");
onFilter("#min-rating", "minRating", true);
onFilter("#sort", "sort");
$("#search").addEventListener("input", (e) => { state.search = e.target.value; renderFilms(); });
$("#hide-watched").addEventListener("change", (e) => { state.hideWatched = e.target.checked; renderFilms(); });
$("#hide-seen").addEventListener("change", (e) => { state.hideSeen = e.target.checked; renderFilms(); });

$("#similar-btn").addEventListener("click", (e) => withBusy(e.currentTarget, similarIdeas));
$("#ai-btn").addEventListener("click", (e) => withBusy(e.currentTarget, aiIdeas));

$("#share-btn").addEventListener("click", async () => {
  const url = location.origin + "/r/" + state.room.id;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: state.room.name, url });
    else { await navigator.clipboard.writeText(url); toast("Enlace copiado. ¡Pásaselo a tu grupo!"); }
  } catch { prompt("Copia este enlace:", url); }
});

$("#room-name").addEventListener("click", async () => {
  const name = prompt("Nuevo nombre de la sala:", state.room.name);
  if (!name || name === state.room.name) return;
  try { setRoom(await api(`/rooms/${state.room.id}`, { method: "PATCH", body: { name } })); } catch (err) { toast(err.message, true); }
});

// ruleta: entre lo que se ve (o las ideas), ponderada por votos
function pickRandom() {
  const pool = state.mode === "ideas" ? state.ideas.map((i) => decorate({ ...i, who: [] })) : state.pickPool;
  if (!pool.length) { toast("No hay películas en la lista actual.", true); return; }
  const weights = pool.map((f) => 1 + (f.votes?.length || 0) * 2);
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  const f = pool[weights.findIndex((w) => (r -= w) < 0)] || pool[0];
  openFilm(f.k, "🎲 La elegida es…", true);
}
$("#random-btn").addEventListener("click", pickRandom);

// ---------- 🔥 Modo match: cada uno desliza en su móvil ----------
const match = { queue: [], current: null };

function skippedKey() { return `skipped:${state.room.id}:${state.me}`; }
function loadSkipped() {
  try { state.skipped = new Set(JSON.parse(localStorage.getItem(skippedKey()) || "[]")); } catch { state.skipped = new Set(); }
}

function buildMatchQueue() {
  const pool = state.mode === "ideas" || state.mode === "foryou" || !state.pickPool.length
    ? aggregate().map(decorate).filter((f) => !f.watched && !(state.hideSeen && f.seenBy.length))
    : state.pickPool;
  const n = state.room.members.length;
  return pool
    .filter((f) => !f.votes.includes(state.me) && !f.vetoes.length && !state.skipped.has(f.k))
    .map((f) => ({ f, w: f.who.length * 3 + f.votes.length * 4 + (f.who.length === n ? 5 : 0) + Math.random() * 3 }))
    .sort((a, b) => b.w - a.w)
    .map((x) => x.f);
}

async function openMatch() {
  if (!state.me) { toast("Primero elige quién eres (panel de la izquierda).", true); $("#whoami").focus(); return; }
  // datos frescos: así ves quién ya ha dicho que sí
  try {
    const room = await api(`/rooms/${state.room.id}?since=${state.room.updatedAt}`);
    if (!room.unchanged) setRoom(room);
  } catch { /* seguimos con lo que hay */ }
  loadSkipped();
  match.queue = buildMatchQueue();
  $("#match-dialog").showModal();
  nextMatchCard();
}

function nextMatchCard() {
  match.current = match.queue.shift() || null;
  const card = $("#match-card");
  card.style.transform = "";
  card.classList.remove("fly-left", "fly-right");
  if (!match.current) {
    card.innerHTML = `<div class="match-empty">🙌 ¡Ya lo has valorado todo!<br><span class="muted small">Cuando el resto termine, las que os gusten a todos saldrán como match. Mira la pestaña «Votadas».</span></div>`;
    $("#match-progress").textContent = "";
    return;
  }
  queueMeta([match.current, ...match.queue.slice(0, 5)]);
  queueWhere([match.current, ...match.queue.slice(0, 5)]);
  renderMatchCard();
}

function renderMatchCard() {
  const f = match.current;
  if (!f) return;
  const n = state.room.members.length;
  const m = metaCache.get(f.k);
  const others = f.votes.filter((id) => id !== state.me).map(memberName).filter(Boolean);
  $("#match-progress").textContent = `${match.queue.length + 1} por valorar`;
  $("#match-card").innerHTML = `
    <div class="poster"><div class="ph">${esc(f.n)}</div><img src="${esc(posterUrl(f))}" alt="" onerror="this.remove()" onload="this.previousElementSibling && this.previousElementSibling.remove()"></div>
    <div class="match-info">
      <h3>${esc(f.n)} ${f.y ? `<small class="muted">${f.y}</small>` : ""}</h3>
      <p class="muted small">${[m?.r && fmtRuntime(m.r), m?.rt && `★ ${m.rt.toFixed(1)}`, (m?.g || []).slice(0, 3).map(genreEs).join(", "), m?.d?.[0]].filter(Boolean).map(esc).join(" · ")}</p>
      ${f.who.length ? `<p class="small">👀 La quieren ver: ${esc(f.who.map(memberName).join(", "))} ${n > 1 ? `(${f.who.length}/${n})` : ""}</p>` : ""}
      ${others.length ? `<p class="small yes-already">★ Ya dijeron que sí: ${esc(others.join(", "))}</p>` : ""}
      ${providersHtml(f.k, 6)}
      ${seenHtml(f)}
    </div>`;
}

async function matchAnswer(kind) {
  const f = match.current;
  if (!f) return;
  const card = $("#match-card");
  card.classList.add(kind === "yes" ? "fly-right" : "fly-left");
  const rid = state.room.id;
  try {
    if (kind === "yes") {
      const { room } = await api(`/rooms/${rid}/votes`, { method: "POST", body: { film: f.k, voter: state.me } });
      setRoom(room);
    } else if (kind === "veto") {
      const { room } = await api(`/rooms/${rid}/vetoes`, { method: "POST", body: { film: f.k, voter: state.me } });
      setRoom(room);
    } else {
      state.skipped.add(f.k);
      localStorage.setItem(skippedKey(), JSON.stringify([...state.skipped].slice(-2000)));
    }
  } catch (err) { toast(err.message, true); }
  if ($("#match-dialog").open) setTimeout(nextMatchCard, 180);
}

function showMatch(f) {
  if ($("#match-dialog").open) $("#match-dialog").close();
  $("#film-dialog").classList.add("is-match");
  openFilm(f.k, "🎉 ¡MATCH! A todos os apetece esta");
}

$("#match-btn").addEventListener("click", openMatch);
$("#match-yes").addEventListener("click", () => matchAnswer("yes"));
$("#match-no").addEventListener("click", () => matchAnswer("no"));
$("#match-veto").addEventListener("click", () => matchAnswer("veto"));
$("#match-close").addEventListener("click", () => $("#match-dialog").close());
$("#film-dialog").addEventListener("close", () => $("#film-dialog").classList.remove("is-match"));
document.addEventListener("keydown", (e) => {
  if (!$("#match-dialog").open) return;
  if (e.key === "ArrowRight") matchAnswer("yes");
  if (e.key === "ArrowLeft") matchAnswer("no");
});
(() => {
  // deslizar con el dedo o el ratón
  const card = $("#match-card");
  let x0 = null;
  card.addEventListener("pointerdown", (e) => { x0 = e.clientX; card.setPointerCapture(e.pointerId); card.classList.add("dragging"); });
  card.addEventListener("pointermove", (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0;
    card.style.transform = `translateX(${dx}px) rotate(${dx / 20}deg)`;
    card.dataset.hint = dx > 60 ? "yes" : dx < -60 ? "no" : "";
  });
  const end = (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0;
    x0 = null;
    card.classList.remove("dragging");
    card.dataset.hint = "";
    if (dx > 100) matchAnswer("yes");
    else if (dx < -100) matchAnswer("no");
    else card.style.transform = "";
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
})();

// ---------- selector de plataformas ----------
function syncPlatformControls() {
  const p = platformPrefs();
  $("#only-platforms-label").classList.toggle("hidden", !p.ids.length);
  $("#only-platforms").checked = p.only && p.ids.length > 0;
  $("#platforms-btn").textContent = p.ids.length ? `📺 Plataformas (${p.ids.length})` : "📺 Plataformas";
}
$("#platforms-btn").addEventListener("click", () => {
  const p = platformPrefs();
  $("#platforms-list").innerHTML = PLATFORMS.map((x) =>
    `<label class="platform"><input type="checkbox" value="${x.id}" ${p.ids.includes(x.id) ? "checked" : ""}> ${esc(x.name)}</label>`).join("");
  $("#platforms-free").checked = p.free;
  $("#platforms-dialog").showModal();
});
$("#platforms-close").addEventListener("click", () => $("#platforms-dialog").close());
$("#platforms-save").addEventListener("click", () => {
  const ids = [...document.querySelectorAll("#platforms-list input:checked")].map((i) => i.value);
  localStorage.setItem("platforms", JSON.stringify({ ids, free: $("#platforms-free").checked, only: ids.length > 0 }));
  $("#platforms-dialog").close();
  syncPlatformControls();
  if (state.room) render();
  if (ids.length) toast("Mostrando solo lo que podéis ver en vuestras plataformas.");
});
$("#only-platforms").addEventListener("change", (e) => {
  localStorage.setItem("platforms", JSON.stringify({ ...platformPrefs(), only: e.target.checked }));
  if (state.room) renderFilms();
});
syncPlatformControls();

window.addEventListener("popstate", route);
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='/']");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); history.pushState(null, "", a.getAttribute("href")); route(); }
});
document.addEventListener("visibilitychange", async () => {
  if (!document.hidden && state.room) {
    try { const room = await api(`/rooms/${state.room.id}?since=${state.room.updatedAt}`); if (!room.unchanged) setRoom(room); } catch {}
  }
});

route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
