import { readLetterboxdExport } from "./zip.js";
import { t, lang, setLang, applyI18n } from "./i18n.js";
import { createDemo } from "./demo.js";
import { starterFilms } from "./starter.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const COLORS = ["#ff6a5e", "#ffd24a", "#7fd6c2", "#f39ac1", "#8fb8ff", "#ff7ab6", "#4dd4c4", "#e8d04b", "#ff8a4c", "#8fd14f", "#7aa7ff", "#d9a0ff"];
const POLL_MS = 15000;
const POLL_IDLE_MS = 45000;
const POLL_MATCH_MS = 6000; // haciendo match: que el aviso llegue a todos casi a la vez
const GRID_LIMIT = 300;
const BRAND = "WatchMatch";

const state = {
  room: null,
  mode: "common",
  min: null,
  search: "",
  sort: "match",
  showVetoed: false,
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
  byK: new Map(), // última lista pintada, para el observador de visibilidad
  justVoted: null,
  animateNext: false,
};

const myUsername = () => localStorage.getItem("myUsername") || "";
const setMyUsername = (u) => u && localStorage.setItem("myUsername", u.toLowerCase());
const stars = (r) => (r ? "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "") : "");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const ic = (n) => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`;
const desktop = matchMedia("(min-width: 1000px)");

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
const genreName = (g) => (lang() === "es" ? GENRES_ES[g] || g : g);

const fmtRuntime = (m) => (m ? (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`) : "");
const listFmt = (arr) => {
  try { return new Intl.ListFormat(lang(), { style: "long", type: "conjunction" }).format(arr); } catch { return arr.join(", "); }
};

let toastTimer;
function toast(msg, error = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", error);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), error ? 6000 : 3200);
}

const haveParam = () => (state.room ? state.room.members.filter((m) => m.rev).map((m) => `${m.id}.${m.rev}`).join(",") : "");

let demo = null; // sala de ejemplo: sus peticiones se resuelven en el navegador
const inDemo = () => state.room?.id === "demo";

async function api(path, opts = {}) {
  if (/^\/rooms\/demo\b/.test(path)) {
    demo ||= createDemo(filmKey, { room: t("demo.room"), me: t("demo.me") });
    const res = demo(path, opts);
    if (!res) throw new Error(t("demo.no"));
    return res;
  }
  let url = "/api" + path;
  if (opts.have) { const h = haveParam(); if (h) url += (url.includes("?") ? "&" : "?") + "have=" + h; }
  const headers = { "X-Lang": lang() };
  if (opts.body) headers["Content-Type"] = "application/json";
  const res = await fetch(url, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t("err.http", { status: res.status }));
  return data;
}
/** Peticiones a la sala actual: el servidor no reenvía los datos de personas que ya tenemos. */
const roomApi = (path, opts = {}) => api(`/rooms/${state.room.id}${path}`, { ...opts, have: true });

function rememberRoom(room) {
  if (room.id === "demo") return;
  const list = JSON.parse(localStorage.getItem("recentRooms") || "[]").filter((r) => r.id !== room.id);
  list.unshift({ id: room.id, name: room.name });
  localStorage.setItem("recentRooms", JSON.stringify(list.slice(0, 8)));
}

const memberById = (id) => state.room.members.find((m) => m.id === id);
const memberName = (id) => memberById(id)?.name;
/** Personas que han traído una lista (Letterboxd o CSV). El resto elige del mazo inicial. */
const listers = () => state.room.members.filter((m) => m.films.length).length;

function memberColor(id) {
  const idx = state.room.members.findIndex((m) => m.id === id);
  return COLORS[(idx < 0 ? 0 : idx) % COLORS.length];
}

function avatarHtml(m, size = "") {
  const cls = "avatar" + (size ? " " + size : "");
  if (m.avatar && size !== "tiny") return `<img class="${cls}" src="${esc(m.avatar)}" alt="" title="${esc(m.name)}" referrerpolicy="no-referrer">`;
  return `<span class="${cls}" style="background:${memberColor(m.id)}" title="${esc(m.name)}">${esc((m.name || "?")[0].toUpperCase())}</span>`;
}

function filmUrl(f) {
  return f.s ? `https://letterboxd.com/film/${f.s}/` : `https://letterboxd.com/search/films/${encodeURIComponent(f.n + (f.y ? " " + f.y : ""))}/`;
}

/** Póster para la ficha: si aún no tenemos la ficha, el servidor redirige al póster. */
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
const metaCache = new Map(); // k -> meta | null (null = no encontrada)
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(META_STORE) || "{}"))) metaCache.set(k, v);
} catch { /* caché corrupta: se ignora */ }

const STARTERS = starterFilms(filmKey);
for (const f of STARTERS) if (!metaCache.get(f.k)) metaCache.set(f.k, f.meta);
const ES_TITLES = new Map(STARTERS.map((f) => [f.k, f.es]));
const titleOf = (f) => (lang() === "es" && ES_TITLES.get(f.k)) || f.n;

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

// ---------- 📺 dónde ver (JustWatch) ----------
const COUNTRIES = ["ES", "MX", "AR", "CO", "CL", "PE", "US", "GB", "IE", "CA", "AU", "FR", "DE", "IT", "PT", "BR", "NL"];
const EU_SKY = ["ES", "PT", "NL"];
const PLATFORMS = [
  { id: "netflix", name: "Netflix", re: /^netflix/i },
  { id: "prime", name: "Prime Video", re: /amazon prime video|^prime video/i },
  { id: "hbo", name: "HBO Max", re: /^(hbo )?max\b|hbo max/i },
  { id: "disney", name: "Disney+", re: /disney/i },
  { id: "appletv", name: "Apple TV+", re: /apple tv(\+| plus)$/i },
  { id: "mubi", name: "MUBI", re: /mubi/i },
  { id: "paramount", name: "Paramount+", re: /paramount/i, c: ["US", "GB", "IE", "CA", "AU", "MX", "AR", "CO", "CL", "PE", "BR", "FR", "DE", "IT"] },
  { id: "skyshowtime", name: "SkyShowtime", re: /sky ?showtime/i, c: EU_SKY },
  { id: "movistar", name: "Movistar Plus+", re: /movistar/i, c: ["ES"] },
  { id: "filmin", name: "Filmin", re: /filmin/i, c: ["ES", "PT", "MX"] },
  { id: "atresplayer", name: "Atresplayer", re: /atresplayer/i, c: ["ES"] },
  { id: "rtve", name: "RTVE Play", re: /rtve/i, c: ["ES"] },
  { id: "flixole", name: "FlixOlé", re: /flixol/i, c: ["ES"] },
  { id: "hulu", name: "Hulu", re: /^hulu/i, c: ["US"] },
  { id: "peacock", name: "Peacock", re: /peacock/i, c: ["US"] },
  { id: "criterion", name: "Criterion Channel", re: /criterion/i, c: ["US", "CA"] },
  { id: "now", name: "NOW", re: /^now\b/i, c: ["GB", "IE"] },
  { id: "bbc", name: "BBC iPlayer", re: /bbc/i, c: ["GB"] },
  { id: "channel4", name: "Channel 4", re: /channel 4/i, c: ["GB"] },
  { id: "vix", name: "ViX", re: /^vix/i, c: ["MX", "AR", "CO", "CL", "PE", "US"] },
  { id: "canal", name: "Canal+", re: /canal\+/i, c: ["FR"] },
  { id: "wow", name: "WOW", re: /^wow\b/i, c: ["DE"] },
  { id: "crave", name: "Crave", re: /crave/i, c: ["CA"] },
  { id: "stan", name: "Stan", re: /^stan\b/i, c: ["AU"] },
  { id: "globoplay", name: "Globoplay", re: /globoplay/i, c: ["BR"] },
  { id: "videoland", name: "Videoland", re: /videoland/i, c: ["NL"] },
];
const platformsFor = (c) => PLATFORMS.filter((p) => !p.c || p.c.includes(c));

function defaultCountry() {
  const region = (navigator.language || "").split("-")[1]?.toUpperCase();
  if (COUNTRIES.includes(region)) return region;
  return lang() === "es" ? "ES" : "US";
}
const country = () => localStorage.getItem("country") || defaultCountry();
const countryName = (c = country()) => {
  try { return new Intl.DisplayNames([lang()], { type: "region" }).of(c); } catch { return c; }
};
const jwLanguage = (c) => (["ES", "MX", "AR", "CO", "CL", "PE"].includes(c) ? "es" : { BR: "pt", PT: "pt", FR: "fr", DE: "de", IT: "it", NL: "nl" }[c] || "en");

const WHERE_STORE = "where:v2";
const WHERE_TTL = 12 * 3600e3;
const whereCache = new Map(); // k -> { found, url, offers }
try {
  const saved = JSON.parse(localStorage.getItem(WHERE_STORE) || "{}");
  if (Date.now() - (saved.at || 0) < WHERE_TTL && saved.country === country()) for (const [k, v] of Object.entries(saved.data || {})) whereCache.set(k, v);
} catch { /* caché corrupta */ }
localStorage.removeItem("where:v1");
let saveWhereTimer;
function persistWhere() {
  clearTimeout(saveWhereTimer);
  saveWhereTimer = setTimeout(() => {
    try {
      const prev = JSON.parse(localStorage.getItem(WHERE_STORE) || "{}");
      const at = prev.country === country() && Date.now() - (prev.at || 0) < WHERE_TTL ? prev.at : Date.now();
      localStorage.setItem(WHERE_STORE, JSON.stringify({ at, country: country(), data: Object.fromEntries([...whereCache.entries()].slice(-1500)) }));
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
    const c = country();
    const giveUp = (it) => { whereInflight.delete(it.k); whereFailed.add(it.k); };
    api("/where", { method: "POST", body: { country: c, language: jwLanguage(c), items: batch.map(({ tries, ...it }) => it) } })
      .then(({ where, pending }) => {
        if (c !== country()) return batch.forEach((it) => whereInflight.delete(it.k)); // cambió el país mientras tanto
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
  const free = [...(w.offers?.FREE || []), ...(w.offers?.ADS || [])];
  const offers = [...(w.offers?.FLATRATE || []), ...(prefs.free ? free : [])];
  return offers.filter((o) => platformsFor(country()).some((p) => prefs.ids.includes(p.id) && p.re.test(o.name)) ||
    (prefs.free && free.includes(o)));
}

function providersHtml(k, max = 4) {
  const w = whereCache.get(k);
  if (!w || !w.found) return "";
  const subs = [...(w.offers?.FLATRATE || []), ...(w.offers?.FREE || []), ...(w.offers?.ADS || [])];
  if (!subs.length) return w.offers?.RENT?.length ? `<div class="providers muted small">${esc(t("where.rentFrom", { price: cheapest(w.offers.RENT) || "" }))}</div>` : "";
  const mine = new Set((onMyPlatforms(k) || []).map((o) => o.name));
  subs.sort((a, b) => (mine.has(b.name) ? 1 : 0) - (mine.has(a.name) ? 1 : 0));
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
  if (!w) return `<p class="muted small">${esc(t("where.loading", { country: countryName() }))}</p>`;
  if (!w.found || !Object.keys(w.offers || {}).length) return `<p class="muted small">${esc(t("where.none", { country: countryName() }))}</p>`;
  const KIND = { FLATRATE: t("where.flatrate"), FREE: t("where.free"), ADS: t("where.ads"), RENT: t("where.rent"), BUY: t("where.buy") };
  const mine = new Set((onMyPlatforms(k) || []).map((o) => o.name));
  return `<div class="where"><h4>${esc(t("where.title", { country: countryName() }))}</h4>` +
    Object.entries(KIND).filter(([kind]) => w.offers[kind]?.length).map(([kind, label]) => `
      <div class="where-row"><span class="where-kind">${esc(label)}</span>
        ${w.offers[kind].map((o) => `<a href="${esc(o.url || w.url || "#")}" target="_blank" rel="noopener" class="where-item ${mine.has(o.name) ? "mine" : ""}" title="${esc(o.name)}">
          <img src="${esc(o.icon)}" alt="" loading="lazy"><span>${esc(o.name)}${o.price ? ` · ${esc(o.price)}` : ""}</span></a>`).join("")}
      </div>`).join("") +
    `<p class="muted small attribution">${t("where.source", { url: esc(w.url || "https://www.justwatch.com") })}${mine.size ? " · " + esc(t("where.mine")) : ""}</p></div>`;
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
  else if (location.pathname === "/demo") openRoom("demo");
  else showHome();
}

function closeDialogs() { $$("dialog[open]").forEach((d) => d.close()); }

function showHome() {
  stopPolling();
  closeDialogs();
  state.room = null;
  $("#home").classList.remove("hidden");
  $("#room").classList.add("hidden");
  $("#room-name").classList.add("hidden");
  $("#invite-btn").classList.add("hidden");
  document.body.classList.remove("in-room");
  document.title = `${BRAND} · ${t("home.title")}`;
  if (myUsername() && !$("#create-user").value) $("#create-user").value = myUsername();
  const recent = JSON.parse(localStorage.getItem("recentRooms") || "[]");
  $("#recent").innerHTML = recent.slice(0, 2).map((r) => `<a href="/r/${esc(r.id)}">${esc(t("home.back", { name: r.name }))} ${ic("chev")}</a>`).join("");
  renderIntro();
}

// ---------- portada: deslizar desde el primer segundo ----------
const INTRO_GOAL = 3;
let intro = { yes: [], no: [] };
try { const x = JSON.parse(localStorage.getItem("intro")); if (Array.isArray(x?.yes) && Array.isArray(x?.no)) intro = x; } catch { /* empezamos de cero */ }
const introDeck = () => { const done = new Set([...intro.yes, ...intro.no]); return STARTERS.filter((f) => !done.has(f.k)); };
const saveIntro = () => localStorage.setItem("intro", JSON.stringify(intro));

function renderIntro(enter = false) {
  const [f, a, b] = introDeck();
  const card = $("#intro-card");
  card.classList.remove("fly-left", "fly-right", "enter");
  card.style.transform = "";
  const img = (x) => (x ? `<img src="${esc(x.meta.p)}" alt="" decoding="async" onerror="this.remove()">` : "");
  $("#intro-next1").innerHTML = img(a);
  $("#intro-next2").innerHTML = img(b);
  card.innerHTML = f
    ? `<div class="ph">${esc(titleOf(f))}</div>${img(f)}
       <span class="stamp yes">${esc(t("match.stampYes"))}</span><span class="stamp no">${esc(t("match.stampNo"))}</span>`
    : `<div class="match-empty">${esc(t("home.deckEnd"))}<br><button class="linkbtn" id="intro-restart">${esc(t("home.restart"))}</button></div>`;
  $("#intro-info").innerHTML = f ? `<b>${esc(titleOf(f))}</b><span>${f.y} · ${fmtRuntime(f.meta.r)} · ${esc(genreName(f.meta.g[0]))}</span>` : "";
  $("#home").style.setProperty("--glow", f ? `url("${f.meta.p}")` : "none");
  $(".intro-actions").classList.toggle("off", !f);
  const n = intro.yes.length;
  const left = INTRO_GOAL - n;
  $("#intro-goal").innerHTML = `<span class="dots" aria-hidden="true">${Array.from({ length: INTRO_GOAL }, (_, i) => `<i class="${i < n ? "on" : ""}"></i>`).join("")}</span>
    <span>${esc(left <= 0 ? t("home.goalDone", { n }) : n === 0 ? t("home.goal", { n: INTRO_GOAL }) : left === 1 ? t("home.goalOne") : t("home.goalMore", { n: left }))}</span>`;
  $("#intro-go").classList.toggle("hidden", left > 0);
  $("#intro-goal").classList.toggle("done", left <= 0);
  if (enter) { void card.offsetWidth; card.classList.add("enter"); }
}

let introBusy = false;
function introAnswer(kind) {
  const [f] = introDeck();
  if (!f || introBusy) return;
  introBusy = true;
  $("#intro-card").classList.add(kind === "yes" ? "fly-right" : "fly-left");
  intro[kind].push(f.k);
  saveIntro();
  if (kind === "yes" && navigator.vibrate) navigator.vibrate(15);
  setTimeout(() => { introBusy = false; renderIntro(true); }, reduceMotion ? 0 : 220);
}
$("#intro-yes").addEventListener("click", () => introAnswer("yes"));
$("#intro-no").addEventListener("click", () => introAnswer("no"));
$("#intro-card").addEventListener("click", (e) => {
  if (e.target.closest("#intro-restart")) { intro = { yes: [], no: [] }; saveIntro(); renderIntro(true); }
});
$("#intro-go").addEventListener("click", () => {
  $("#start-name").value = localStorage.getItem("myName") || "";
  $("#start-dialog").showModal();
  $("#start-name").focus();
});
$("#open-lb").addEventListener("click", () => { $("#lb-dialog").showModal(); $("#create-user").focus(); });

/** Entra en una sala solo con el nombre, llevándose lo que ya ha deslizado en la portada. */
async function joinQuick(roomId, name) {
  const { member } = await api(`/rooms/${roomId}/members/quick`, { method: "POST", body: { name, picks: intro.yes } });
  localStorage.setItem("myName", name);
  localStorage.setItem("me:" + roomId, member.id);
  localStorage.setItem(`skipped:${roomId}:${member.id}`, JSON.stringify(intro.no));
  return member;
}

$("#start-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#start-name").value.trim();
  if (!name) return $("#start-name").focus();
  await withBusy($("#start-form button"), async () => {
    const room = await api("/rooms", { method: "POST", body: { name: t("start.room", { name }) } });
    await joinQuick(room.id, name);
    history.pushState(null, "", `/r/${room.id}`);
    await openRoom(room.id);
    if (state.room) $("#invite-dialog").showModal();
  });
});
$("#invite-send").addEventListener("click", () => inviteFriends());
$("#invite-later").addEventListener("click", () => { $("#invite-dialog").close(); openMatch(); });

async function openRoom(id) {
  closeDialogs();
  $("#home").classList.add("hidden");
  $("#room").classList.remove("hidden");
  $("#room-name").classList.remove("hidden");
  $("#invite-btn").classList.remove("hidden");
  document.body.classList.add("in-room");
  if (state.room?.id !== id) { state.room = null; state.min = null; $("#grid").innerHTML = ""; }
  state.me = id === "demo" ? "demo-me" : localStorage.getItem("me:" + id);
  $("#invite-label").dataset.i18n = id === "demo" ? "demo.cta" : "room.invite";
  applyI18n($("#invite-btn"));
  state.ideas = [];
  state.ideasSeen = new Set();
  state.animateNext = true;
  $("#ideas-grid").innerHTML = "";
  $("#ideas-status").textContent = "";
  try {
    setRoom(await api(`/rooms/${id}`));
    startPolling();
    state.autoMatched = false;
    if (!state.me && !sessionStorage.getItem("skipWelcome:" + id)) openWelcome();
    else autoMatch();
  } catch (e) {
    toast(e.message, true);
    history.replaceState(null, "", "/");
    showHome();
  }
}

/** Completa las personas que el servidor no reenvió (no han cambiado). null si falta alguna. */
function hydrate(room) {
  const prev = state.room && state.room.id === room.id ? new Map(state.room.members.map((m) => [m.id, m])) : new Map();
  let missing = false;
  room.members = room.members.map((m) => {
    if (!m.same) return m;
    const p = prev.get(m.id);
    if (p && p.rev === m.rev) return p;
    missing = true;
    return m;
  });
  return missing ? null : room;
}

function setRoom(raw) {
  const room = hydrate(raw);
  if (!room) { // no debería pasar: pedimos la sala entera
    api(`/rooms/${raw.id}`).then(setRoom).catch(() => {});
    return;
  }
  const prevCount = state.room && state.room.id === room.id ? state.room.members.length : null;
  room.vetoes ||= {};
  room.extras ||= {};
  room.watched ||= [];
  room.history ||= [];
  state.room = room;
  const n = room.members.length;
  if (state.min === null || prevCount !== n) state.min = Math.max(1, listers());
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
  const stale = state.room.members.find((m) => m.username && (!m.seenAt || now - m.seenAt > 12 * 3600e3));
  const old = state.room.members.find((m) => m.source === "letterboxd" && now - (m.syncedAt || 0) > 24 * 3600e3);
  const target = stale || old;
  if (!target) return;
  const roomId = state.room.id;
  state.syncing.add(target.id);
  try {
    const { room } = await roomApi(stale ? `/members/${target.id}/seen` : `/members/${target.id}/refresh`, { method: "POST" });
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

// sondeo: cada 15 s mientras se usa; más espaciado si nadie toca nada; nada con la pestaña oculta
let pollTimer;
let lastActivity = Date.now();
async function poll() {
  if (!document.hidden && state.room) {
    try {
      const room = await api(`/rooms/${state.room.id}?since=${state.room.updatedAt}`, { have: true });
      if (!room.unchanged && room.updatedAt !== state.room?.updatedAt && room.id === state.room?.id) { lastActivity = Date.now(); setRoom(room); autoMatch(); }
    } catch { /* silencioso */ }
  }
  schedulePoll();
}
function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, Date.now() - lastActivity > 180000 ? POLL_IDLE_MS : $("#match-dialog").open ? POLL_MATCH_MS : POLL_MS);
}
function startPolling() { lastActivity = Date.now(); schedulePoll(); }
function stopPolling() { clearTimeout(pollTimer); }
addEventListener("pointerdown", () => { lastActivity = Date.now(); }, { passive: true });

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
  // si alguien ha entrado sin lista, todos eligen también del mazo inicial
  if (state.room.members.some((m) => !m.films.length)) {
    for (const f of STARTERS) if (!map.has(f.k)) map.set(f.k, { k: f.k, s: f.s, n: f.n, y: f.y, who: [], starter: true });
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
  const q = slugify(state.search.trim());
  let list = aggregate().map(decorate);
  if (state.mode === "common") list = list.filter((f) => f.who.length >= state.min || f.extra || f.starter);
  if (state.mode === "votes") list = list.filter((f) => f.votes.length);
  if (!state.showVetoed) list = list.filter((f) => !f.vetoes.length);
  if (state.hideSeen) list = list.filter((f) => !f.watched && !f.seenBy.length);
  if (q) list = list.filter((f) => slugify(f.n + " " + titleOf(f)).includes(q) || String(f.y || "").includes(q));
  return list;
}

function sortList(list) {
  const byTitle = (a, b) => a.n.localeCompare(b.n, lang());
  const meta = (f) => metaCache.get(f.k) || {};
  const sorters = {
    match: (a, b) => b.who.length - a.who.length || b.votes.length - a.votes.length || (meta(b).rt || 0) - (meta(a).rt || 0) || byTitle(a, b),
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

function activeFilterCount() {
  const n = state.room ? listers() : 0;
  return [state.maxRuntime || state.minRuntime, state.genre, state.minRating, platformFilterOn(),
    state.mode === "common" && n > 1 && state.min < n, !state.hideSeen, state.showVetoed].filter(Boolean).length;
}

// ---------- render ----------
function render() {
  const room = state.room;
  const n = room.members.length;
  document.title = `${room.name} · ${BRAND}`;
  $("#room-name").innerHTML = `<span>${esc(room.name)}</span>${ic("pencil")}`;

  // tira de personas
  const shown = room.members.slice(0, 6);
  $("#people-avatars").innerHTML = shown.map((m) => avatarHtml(m, "small")).join("") +
    (n > shown.length ? `<span class="avatar small more">+${n - shown.length}</span>` : "");
  const names = room.members.map((m) => (m.id === state.me ? t("people.you") : m.name));
  $("#people-label").textContent = !n ? t("people.empty") : n === 1 ? t("people.onlyOne", { name: names[0] }) : listFmt(names);

  renderPeople();
  if (desktop.matches) syncFilterControls();
  // cada pestaña aparece cuando tiene algo que enseñar
  const single = listers() < 2;
  const hide = { common: single, foryou: !room.members.some((m) => m.id !== state.me && m.seen?.length) };
  if (hide[state.mode] && state.mode !== "common") state.mode = "common";
  const active = single && state.mode === "common" ? "all" : state.mode;
  $$("#mode-seg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === active);
    b.classList.toggle("hidden", !!hide[b.dataset.mode]);
  });
  $("#ideas").classList.toggle("hidden", state.mode !== "ideas");
  $("#foryou").classList.toggle("hidden", state.mode !== "foryou");
  renderFilms();
}

function renderPeople() {
  const room = state.room;
  $("#member-list").innerHTML = room.members.map((m) => `
    <li class="member ${m.id === state.me ? "me" : ""}">
      ${avatarHtml(m)}
      <div class="info">
        <b>${esc(m.name)}${m.id === state.me ? ` <span class="pill">${esc(t("people.youTag"))}</span>` : ""}</b>
        <span>${m.source === "quick" ? esc(t("people.votesN", { n: Object.values(room.votes).filter((v) => v.includes(m.id)).length })) : esc(t("people.wl", { n: m.films.length }))}${m.truncated ? " " + esc(t("people.partial")) : ""} ${m.source === "quick" ? "" : " · " + (m.username ? "@" + esc(m.username) : "CSV")}</span>
        <span>${esc(state.syncing.has(m.id) ? t("people.syncing") : m.seen ? t(m.seenComplete ? "people.seen" : "people.seenRecent", { n: m.seen.length }) : m.username ? t("people.seenPending") : "")}</span>
      </div>
      ${m.id !== state.me ? `<button class="iconbtn" data-iam="${m.id}" title="${esc(t("people.iam"))}">${esc(t("people.iamShort"))}</button>` : ""}
      ${m.source === "letterboxd" ? `<button class="iconbtn" data-refresh="${m.id}" title="${esc(t("people.refresh"))}">${ic("refresh")}</button>` : ""}
      <button class="iconbtn" data-remove="${m.id}" title="${esc(t("people.remove"))}">${ic("x")}</button>
    </li>`).join("") || `<li class="muted small">${esc(t("people.none"))}</li>`;

  // si solo tenemos tus vistas recientes (RSS), te sugerimos el export completo
  const me = memberById(state.me);
  const partial = me?.username && me.seenSource !== "zip" && me.seenSource !== "films" && localStorage.getItem("nudgeZip") !== "no";
  $("#zip-nudge").classList.toggle("hidden", !partial);
  if (partial) {
    $("#zip-nudge").innerHTML = `${t("people.nudge")} <div class="row"><button class="btn small" id="open-zip">${esc(t("people.import"))}</button> <button class="btn ghost small" id="hide-nudge">${esc(t("people.notNow"))}</button></div>`;
  }
  renderAffinity();
  renderHistory();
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
  $("#affinity").innerHTML = `<h4>${esc(t("aff.title"))}</h4>` + pairs.slice(0, 12).map((p) => `
    <div class="pair">
      <div class="pair-head"><span>${esc(p.a.name)} & ${esc(p.b.name)}</span>
        <span>${p.compat !== null ? `<b title="${esc(t("aff.compatTitle", { n: p.n }))}">${p.compat}%</b> · ` : ""}<span class="muted">${esc(t("aff.common", { n: p.common }))}</span></span></div>
      ${p.compat !== null ? `<div class="bar"><i style="--w:${p.compat}%"></i></div>` : ""}
      ${p.worst && p.worst.diff >= 2 ? `<div class="muted small">${esc(t("aff.divides", { film: p.worst.f.n, a: stars(p.worst.ra), b: stars(p.worst.rb) }))}</div>` : ""}
      ${p.best ? `<div class="muted small">${esc(t("aff.unites", { film: p.best.f.n }))}</div>` : ""}
    </div>`).join("") +
    (pairs.some((p) => p.compat !== null) ? "" : `<p class="muted small">${esc(t("aff.needRatings"))}</p>`);
}

function renderHistory() {
  const h = state.room.history || [];
  $("#history").innerHTML = h.length ? `<h4>${esc(t("history.title"))}</h4>` + h.slice(0, 8).map((x) => `
    <div class="pair row-pair"><a href="${filmUrl(x)}" target="_blank" rel="noopener">${esc(x.n)}</a>
      <span class="muted small">${new Date(x.at).toLocaleDateString(lang(), { day: "numeric", month: "short" })}</span></div>`).join("") : "";
}

function updateGenreOptions(films) {
  const genres = new Set();
  for (const f of films) for (const g of metaCache.get(f.k)?.g || []) genres.add(g);
  if (state.genre) genres.add(state.genre);
  const sorted = [...genres].sort((a, b) => genreName(a).localeCompare(genreName(b), lang()));
  if ($("#genre") === document.activeElement && desktop.matches) return; // no tocar el desplegable abierto
  const html = `<option value="">${esc(t("filters.anyGenre"))}</option>` + sorted.map((g) => `<option value="${esc(g)}" ${g === state.genre ? "selected" : ""}>${esc(genreName(g))}</option>`).join("");
  if ($("#genre")._h !== html) { $("#genre").innerHTML = html; $("#genre")._h = html; }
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
  const parts = by.slice(0, 3).map((x) => `${esc(memberName(x.id) || "?")}${x.r ? " " + stars(x.r) : ""}${x.l ? " ♥" : ""}`);
  return `<div class="seen" title="${esc(t("card.seenTitle"))}">${ic("eye")} ${parts.join(" · ")}${by.length > 3 ? ` +${by.length - 3}` : ""}</div>`;
}

/** Póster de tarjeta: solo con la ficha ya cargada (así no gastamos una petición por póster). */
function cardPosterHtml(f) {
  const m = metaCache.get(f.k);
  const ph = `<div class="ph ${m === undefined && !failed.has(f.k) ? "loading" : ""}">${esc(f.n)}</div>`;
  if (!m || !m.p) return ph;
  return `${ph}<img loading="lazy" decoding="async" src="${esc(m.p)}" alt="" onload="this.classList.add('in');this.previousElementSibling&&this.previousElementSibling.remove()" onerror="this.remove()">`;
}

function cardHtml(f, n, extraBody = "") {
  const voted = state.me && f.votes?.includes(state.me);
  const vetoed = state.me && f.vetoes?.includes(state.me);
  const lists = listers();
  const all = lists > 1 && f.who.length === lists;
  return `
    <article class="card ${f.watched ? "watched" : ""} ${f.vetoes?.length ? "vetoed" : ""}" data-k="${esc(f.k)}">
      <div class="poster" data-open="${esc(f.k)}" role="button" tabindex="0" aria-label="${esc(f.n)}">
        ${cardPosterHtml(f)}
        ${lists > 1 && f.who.length ? `<span class="badge ${all ? "all" : ""}">${all ? esc(t("card.all")) : `${f.who.length}/${lists}`}</span>` : ""}
        ${f.extra ? `<span class="tag">${esc(t("card.suggested"))}</span>` : ""}
        <div class="actions">
          <a href="${filmUrl(f)}" target="_blank" rel="noopener" title="${esc(t("card.letterboxd"))}">${ic("out")}</a>
          ${f.votes ? `<button data-veto="${esc(f.k)}" title="${esc(t(vetoed ? "card.unveto" : "card.veto"))}">${ic(vetoed ? "undo" : "ban")}</button>
          <button data-watched="${esc(f.k)}" title="${esc(t(f.watched ? "card.unwatch" : "card.watch"))}">${ic(f.watched ? "undo" : "check")}</button>` : ""}
        </div>
      </div>
      <div class="title">${esc(titleOf(f))} ${f.y ? `<small>${f.y}</small>` : ""}</div>
      ${factsHtml(f.k)}
      ${providersHtml(f.k)}
      ${seenHtml(f)}
      ${extraBody}
      <div class="meta">
        <div class="who">${f.who.map(memberById).filter(Boolean).map((m) => avatarHtml(m, "tiny")).join("")}</div>
        ${f.votes ? `<button class="vote ${voted ? "on" : ""} ${state.justVoted === f.k ? "pop" : ""}" data-vote="${esc(f.k)}" title="${esc(f.votes.map(memberName).filter(Boolean).join(", ") || t("card.vote"))}" aria-pressed="${voted ? "true" : "false"}">${ic("heart")}${f.votes.length || ""}</button>` : ""}
      </div>
    </article>`;
}

/**
 * Pinta una cuadrícula sin rehacer lo que no ha cambiado (los pósters no parpadean y
 * solo se animan las tarjetas nuevas).
 */
function patchGrid(el, items, animate) {
  const old = new Map([...el.children].filter((c) => c.dataset.k).map((c) => [c.dataset.k, c]));
  [...el.children].filter((c) => !c.dataset.k).forEach((c) => c.remove());
  let prev = null;
  let i = 0;
  for (const { k, html } of items) {
    let node = old.get(k);
    if (node) old.delete(k);
    if (!node || node._h !== html) {
      const tpl = document.createElement("template");
      tpl.innerHTML = html.trim();
      const fresh = tpl.content.firstElementChild;
      fresh._h = html;
      if (!node && animate && !reduceMotion) { fresh.classList.add("enter"); fresh.style.setProperty("--i", Math.min(i, 14)); }
      if (node) node.replaceWith(fresh);
      node = fresh;
    }
    const want = prev ? prev.nextSibling : el.firstChild;
    if (want !== node) el.insertBefore(node, want);
    prev = node;
    i++;
  }
  for (const n of old.values()) n.remove();
  observeCards(el);
}

// fichas y plataformas de lo que va apareciendo en pantalla (no de toda la lista de golpe)
const visibleObserver = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  const films = entries.filter((e) => e.isIntersecting).map((e) => state.byK.get(e.target.dataset.k)).filter(Boolean);
  if (!films.length) return;
  queueMeta(films);
  queueWhere(films);
}, { rootMargin: "400px 0px" }) : null;
function observeCards(el) {
  if (!visibleObserver) return;
  for (const c of el.children) if (c.dataset.k && !c._obs) { c._obs = true; visibleObserver.observe(c); }
}

function renderFilms() {
  const room = state.room;
  const n = room.members.length;
  const ideasMode = state.mode === "ideas" || state.mode === "foryou";
  const animate = state.animateNext;
  state.animateNext = false;
  const fc = activeFilterCount();
  $("#filters-count").textContent = fc;
  $("#filters-count").classList.toggle("hidden", !fc);
  $("#side-reset").classList.toggle("hidden", !fc);

  if (!n) {
    renderTicket();
    $("#summary").innerHTML = "";
    patchGrid($("#grid"), [], false);
    $("#grid-more").textContent = "";
    $("#meta-status").classList.add("hidden");
    $("#empty").classList.remove("hidden");
    $("#empty").innerHTML = `<p>${esc(t("empty.noMembers"))}</p><button class="btn primary" data-act="welcome">${esc(t("empty.addMe"))}</button>`;
    return;
  }

  const base = sortList(baseList());
  state.byK = new Map(base.map((f) => [f.k, f]));
  // lo primero que se ve, y todo si hay filtros que necesitan las fichas
  if (!ideasMode) {
    queueMeta(needsMeta() ? base : base.slice(0, 36));
    queueWhere(platformFilterOn() ? base : base.slice(0, 36));
  }
  updateGenreOptions(base);

  let unknown = 0;
  const list = base.filter((f) => {
    const ok = passesMetaFilters(f.k);
    if (ok === null) unknown++;
    return ok === true;
  });
  state.pickPool = list;
  $("#grid").classList.toggle("same", state.mode === "common" && state.min >= listers()); // todas son de todos: la etiqueta sobra
  renderTicket();

  const total = aggregate().filter((f) => f.who.length);
  const allCommon = n > 1 ? total.filter((f) => f.who.length === listers()).length : total.length;
  $("#summary").innerHTML = listers() < 2 && !ideasMode
    ? t("summary.simple", { n: list.length }) + (n > 1 ? "" : ` <button class="linkbtn" data-act="invite">${esc(t("summary.inviteCta"))}</button>`)
    : n > 1 ? t("summary.group", { common: allCommon, total: total.length }) + (ideasMode ? "" : " · " + t("summary.showing", { n: list.length }))
    : `${t("summary.alone", { n: list.length })} <button class="linkbtn" data-act="invite">${esc(t("summary.inviteCta"))}</button>`;

  const busy = (metaProgress.total > 0 && metaProgress.done < metaProgress.total) || whereInflight.size > 0;
  $("#meta-status").classList.toggle("hidden", !(unknown && busy) || ideasMode);
  $("#meta-status").textContent = platformFilterOn() ? t("status.checkingPlatforms", { n: list.length }) : t("status.checking", { done: metaProgress.done, total: metaProgress.total });

  if (ideasMode) {
    patchGrid($("#grid"), [], false);
    $("#grid-more").textContent = "";
    $("#empty").classList.add("hidden");
    if (state.mode === "ideas") renderIdeas(); else renderForYou();
    return;
  }

  $("#empty").classList.toggle("hidden", list.length > 0 || (unknown > 0 && busy));
  if (!list.length) {
    const lower = state.mode === "common" && state.min > 1;
    $("#empty").innerHTML = state.mode === "votes"
      ? `<p>${esc(t("empty.noVotes"))}</p><button class="btn primary" data-act="match">${ic("heart")} ${esc(t("action.match"))}</button>`
      : `<p>${esc(t(state.mode === "common" && n > 1 ? "empty.noCommon" : "empty.noResults"))}</p>
         <div class="row center-row">
           ${lower ? `<button class="btn" data-act="lower">${esc(t("empty.lower", { n: state.min - 1, total: listers() }))}</button>` : ""}
           ${fc ? `<button class="btn" data-act="reset">${esc(t("filters.reset"))}</button>` : ""}
           <button class="btn" data-act="ideas">${esc(t("empty.ideas"))}</button>
         </div>`;
  }

  patchGrid($("#grid"), list.slice(0, GRID_LIMIT).map((f) => ({ k: f.k, html: cardHtml(f, n) })), animate);
  $("#grid-more").textContent = list.length > GRID_LIMIT ? t("grid.more", { n: list.length - GRID_LIMIT }) : "";
  $("#filters-apply").textContent = t("filters.apply", { n: list.length });
  state.justVoted = null;
}

/** La entrada amarilla: cuántas te quedan por valorar y las primeras del mazo. */
function renderTicket() {
  if (!state.room.members.length) { $("#fan").innerHTML = ""; $("#ticket-n").textContent = ""; $("#ticket-text").textContent = t("welcome.first"); return; }
  if (state.me) loadSkipped();
  const queue = buildMatchQueue();
  $("#ticket-n").textContent = queue.length || "";
  $("#ticket-text").textContent = queue.length ? t("ticket.left", { n: queue.length }) : t("ticket.done");
  const html = desktop.matches ? queue.filter((f) => metaCache.get(f.k)?.p).slice(0, 3).map((f) => `<img src="${esc(metaCache.get(f.k).p)}" alt="" onerror="this.remove()">`).join("") : "";
  if ($("#fan")._h !== html) { $("#fan").innerHTML = html; $("#fan")._h = html; }
}

// ---------- ideas: cuando no hay (suficiente) en común ----------
function renderIdeas() {
  const n = state.room.members.length;
  const inRoom = new Map(aggregate().map((f) => [f.k, f]));
  const shown = state.ideas.filter((i) => passesMetaFilters(i.k) !== false);
  shown.forEach((i) => state.byK.set(i.k, i));
  patchGrid($("#ideas-grid"), shown.map((idea) => {
    const f = { ...(inRoom.get(idea.k) || { k: idea.k, s: idea.s, n: idea.n, y: idea.y, who: [] }), s: idea.s || inRoom.get(idea.k)?.s };
    const added = !!state.room.extras[idea.k];
    const body = `<p class="reason">${esc(idea.why)}</p>
      <button class="btn small ${added ? "" : "primary"}" data-extra="${esc(idea.k)}">${esc(t(added ? "ideas.added" : "ideas.add"))}</button>`;
    return { k: idea.k, html: cardHtml(decorate(f), n, body) };
  }), true);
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
  return fans.map((x) => `${esc(memberName(x.id))} ${x.r ? stars(x.r) : ""}${x.l ? " ♥" : ""}`).join(" · ");
}

function renderForYou() {
  const box = $("#foryou");
  const n = state.room.members.length;
  if (!state.me) {
    box.innerHTML = `<p>${esc(t("foryou.whoami"))}</p><button class="btn primary" data-act="welcome">${esc(t("foryou.whoamiBtn"))}</button>`;
    return;
  }
  const anySeen = state.room.members.some((m) => m.id !== state.me && m.seen?.length);
  if (!anySeen) {
    box.innerHTML = `<p class="muted">${esc(t("foryou.empty"))}</p>`;
    return;
  }
  const recs = recommendationsFor(state.me);
  const pass = (r) => passesMetaFilters(r.k) !== false;
  const inWl = recs.filter((r) => r.inWatchlist && pass(r)).slice(0, 18);
  const discover = recs.filter((r) => !r.inWatchlist && pass(r)).slice(0, 24);
  queueMeta([...inWl, ...discover]);
  queueWhere([...inWl, ...discover]);
  state.forYou = [...inWl, ...discover].map((r) => ({ ...r, why: t("foryou.why", { names: listFmt(r.fans.map((x) => memberName(x.id))) }) }));
  const cards = (list) => list.map((r) => cardHtml(decorate(aggregate().find((f) => f.k === r.k) || { k: r.k, s: r.s, n: r.n, y: r.y, who: [] }), n)).join("");
  const pushes = pushesFrom(state.me);
  box.innerHTML = `
    ${inWl.length ? `<h3 class="section">${esc(t("foryou.inWl"))}</h3><div class="grid">${cards(inWl)}</div>` : ""}
    ${discover.length ? `<h3 class="section">${esc(t("foryou.discover"))}</h3><div class="grid">${cards(discover)}</div>` : ""}
    ${!inWl.length && !discover.length ? `<p class="muted">${esc(t("foryou.nothing"))}</p>` : ""}
    ${pushes.length ? `<h3 class="section">${esc(t("foryou.push"))}</h3>
      <p class="muted small">${esc(t("foryou.pushHelp"))}</p>
      ${pushes.map(({ friend, films }) => `<div class="push"><b>${esc(friend.name)}</b>${films.map((f) =>
        `<button class="pill share" data-share="${esc(f.k)}" data-to="${esc(friend.name)}" data-r="${f.r || ""}">${esc(f.n)} ${f.r ? stars(f.r) : "♥"} ${ic("share")}</button>`).join("")}</div>`).join("")}` : ""}`;
}

// ---------- compartir ----------
const isTouch = () => matchMedia("(pointer: coarse)").matches;

async function shareText(text, url = "") {
  if (navigator.share && isTouch()) {
    try { await navigator.share(url ? { text, url } : { text }); } catch { /* cancelado */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url ? `${text} ${url}` : text);
    toast(t("share.copied"));
  } catch { prompt(t("share.copyPrompt"), url || text); }
}

async function shareFilm(f, { to = "", rating = null } = {}) {
  const meta = metaCache.get(f.k);
  const url = filmUrl({ ...f, s: f.s || meta?.s });
  const me = memberName(state.me);
  const text = t("share.film", { to, title: f.n, year: f.y ? ` (${f.y})` : "", rating: rating ? stars(rating) : "", runtime: meta?.r ? fmtRuntime(meta.r) : "" }) +
    `\n${url}` + (me ? `\n— ${me}, ${t("share.via", { brand: BRAND })}` : "");
  if (navigator.share && isTouch()) {
    try { await navigator.share({ text }); } catch { /* cancelado */ }
    return;
  }
  window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
}

const leaveDemo = () => { history.pushState(null, "", "/"); route(); scrollTo(0, 0); };

/** Imagen vertical (historias) con el match. Sin cartel: los de Letterboxd no se pueden copiar a un lienzo. */
async function matchImage(f) {
  await document.fonts.load("850 100px Archivo");
  const W = 1080, H = 1920, c = Object.assign(document.createElement("canvas"), { width: W, height: H });
  const x = c.getContext("2d");
  const font = (size, weight = 850, stretch = "expanded") => { x.font = `${weight} ${size}px Archivo`; x.fontStretch = stretch; };
  x.fillStyle = "#ffd24a"; x.fillRect(0, 0, W, H);
  // confeti por los bordes, siempre igual para la misma película
  let seed = [...f.k].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 170; i++) {
    const a = rnd(), b = rnd();
    const px = a * W, py = b * H;
    if (px > 90 && px < W - 90 && py > 270) continue;
    x.save(); x.translate(px, py); x.rotate(a * 9 + b * 5);
    x.fillStyle = ["#ff4b3e", "#fff4df", "#26070f"][i % 3]; x.fillRect(-13, -20, 26, 40); x.restore();
  }
  const disc = (cx, color) => { x.fillStyle = color; x.beginPath(); x.arc(cx, 500, 170, 0, 7); x.fill(); };
  disc(445, "#ff4b3e"); disc(635, "#26070f");
  x.save(); x.beginPath(); x.arc(445, 500, 170, 0, 7); x.clip(); disc(635, "#fff4df"); x.restore();
  x.fillStyle = "#26070f"; x.textAlign = "center"; x.textBaseline = "alphabetic";
  const fit = (text, max, size, ...rest) => { font(size, ...rest); while (x.measureText(text).width > max && size > 30) font((size -= 4), ...rest); return size; };
  fit(t("share.imgMatch"), 860, 170); x.fillText(t("share.imgMatch"), W / 2, 850);
  font(46, 600, "normal"); x.fillText(t("share.imgTonight"), W / 2, 975);
  // el título, en las líneas que hagan falta
  let size = 124, lines;
  do {
    font(size); lines = [];
    for (const w of titleOf(f).split(" ")) {
      const last = lines.at(-1);
      if (last && x.measureText(last + " " + w).width <= 900) lines[lines.length - 1] = last + " " + w; else lines.push(w);
    }
    if (lines.length <= 4 && lines.every((l) => x.measureText(l).width <= 900)) break;
    size -= 6;
  } while (size > 44);
  lines.forEach((l, i) => x.fillText(l, W / 2, 1060 + size * 0.75 + i * size * 1.02));
  const y = 1060 + size * 0.75 + lines.length * size * 1.02;
  const m = metaCache.get(f.k), who = listFmt(state.room.members.map((p) => p.name));
  const facts = [f.y, m?.r && fmtRuntime(m.r)].filter(Boolean).join(" · ");
  font(46, 600, "normal"); x.fillText(facts, W / 2, y + 10);
  fit(who, 860, 50, 700, "normal"); x.fillText(who, W / 2, H - 330);
  font(48); x.fillText(BRAND, W / 2, H - 170);
  font(34, 600, "normal"); x.fillText(location.host, W / 2, H - 115);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

async function shareMatch(f) {
  const file = new File([await matchImage(f)], "watchmatch.png", { type: "image/png" });
  if (isTouch() && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], text: t("share.matchText", { title: titleOf(f) }) }); } catch { /* cancelado */ }
    return;
  }
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(t("share.saved"));
}

function inviteFriends() {
  if (inDemo()) return leaveDemo();
  const url = location.origin + "/r/" + state.room.id;
  if (navigator.share && isTouch()) {
    navigator.share({ title: state.room.name, text: t("share.invite", { room: state.room.name, brand: BRAND }), url }).catch(() => {});
    return;
  }
  navigator.clipboard.writeText(url).then(() => toast(t("share.linkCopied")), () => prompt(t("share.copyPrompt"), url));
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
  if (!members.length) return toast(t("ideas.needMembers"), true);
  const status = $("#ideas-status");
  status.textContent = t("ideas.searching");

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
  for (const [k] of cands) if ((owners.get(k)?.size || 0) >= members.length) cands.delete(k);
  // quien ya la tiene en su watchlist también cuenta como "le encaja"
  for (const c of cands.values()) {
    c.has = owners.get(c.k) || new Set();
    c.score = new Set([...c.fans, ...c.has]).size * 10 + c.from.length + c.has.size * 3;
  }
  let ranked = [...cands.values()].sort((a, b) => b.score - a.score).slice(0, 30);
  if (!ranked.length) { status.textContent = t("ideas.noneSimilar"); return; }

  status.textContent = t("ideas.checking");
  await ensureMeta(ranked);
  if (platformFilterOn()) { status.textContent = t("ideas.checkingPlatforms"); await ensureWhere(ranked); }
  else queueWhere(ranked);
  ranked = ranked.filter((c) => passesMetaFilters(c.k) === true).slice(0, 12);

  state.ideas = ranked.map((c) => {
    const parts = c.from.map((f) => `${f.n} (${memberName(f.owner)})`);
    const has = [...c.has].map(memberName).filter(Boolean);
    let why = parts.length ? t("ideas.likeThese", { films: parts.join(", ") }) : "";
    if (has.length) why += " " + t("ideas.alreadyIn", { names: listFmt(has) });
    return { k: c.k, s: metaCache.get(c.k)?.s || c.s, n: c.n, y: c.y, why: why.trim() };
  });
  state.ideas.forEach((i) => state.ideasSeen.add(i.k));
  status.textContent = state.ideas.length ? t("ideas.similarDone") : t("ideas.noneFilters");
  renderIdeas();
}

async function aiIdeas() {
  const status = $("#ideas-status");
  status.textContent = t("ideas.aiThinking");
  try {
    const { recs } = await roomApi("/ai", {
      method: "POST",
      body: {
        mood: $("#mood").value,
        minRuntime: state.minRuntime,
        maxRuntime: state.maxRuntime,
        exclude: state.ideas.map((i) => i.n + (i.y ? ` (${i.y})` : "")),
      },
    });
    const items = recs.map((r) => ({ k: filmKey(r.title, r.year), n: r.title, y: r.year, why: r.reason }));
    status.textContent = t("ideas.aiChecking");
    await ensureMeta(items);
    if (platformFilterOn()) await ensureWhere(items); else queueWhere(items);
    // Solo las que existen de verdad (la IA a veces se inventa cosas) y pasan los filtros
    const ok = items.filter((i) => metaCache.get(i.k) && passesMetaFilters(i.k) === true && !(state.hideSeen && state.seenIdx.has(i.k)));
    state.ideas = ok.map((i) => ({ ...i, s: metaCache.get(i.k).s, n: metaCache.get(i.k).n || i.n }));
    state.ideas.forEach((i) => state.ideasSeen.add(i.k));
    const dropped = items.length - ok.length;
    status.textContent = ok.length ? t("ideas.aiDone", { dropped }) : t("ideas.aiNone");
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
  const d = $("#film-dialog");
  $("#fd-kicker").textContent = kicker;
  $("#fd-title").textContent = titleOf(base) + (base.y ? ` (${base.y})` : "");
  $("#fd-poster").src = posterUrl(base);
  $("#fd-bg").style.backgroundImage = `url("${posterUrl(base).replace(/["\\]/g, "")}")`;
  d.scrollTop = 0;
  $("#fd-similar").innerHTML = "";
  $("#fd-title").dataset.k = k;
  const fill = () => {
    if ($("#fd-title").dataset.k !== k) return;
    const f = decorate(findFilm(k) || base);
    $("#fd-where").innerHTML = metaCache.get(k) === null ? "" : whereSectionHtml(k);
    const m = metaCache.get(k);
    const bits = [];
    if (m?.d?.length) bits.push(t("film.directedBy", { names: m.d.join(", ") }));
    if (m?.r) bits.push(fmtRuntime(m.r));
    if (m?.rt) bits.push(t("film.lbRating", { r: m.rt.toFixed(2) }));
    $("#fd-meta").innerHTML = (bits.length ? esc(bits.join(" · ")) : metaCache.has(k) ? "" : esc(t("film.loading"))) +
      (m?.g?.length ? "<br>" + m.g.map((g) => `<span class="pill">${esc(genreName(g))}</span>`).join("") : "");
    const who = f.who.map(memberName).filter(Boolean);
    const votes = f.votes.map(memberName).filter(Boolean);
    const vetoes = f.vetoes.map(memberName).filter(Boolean);
    $("#fd-who").innerHTML = [
      who.length ? `<p>${esc(t("film.wantIt"))}: <b>${esc(listFmt(who))}</b></p>` : idea ? `<p>${esc(idea.why)}</p>` : "",
      votes.length ? `<p class="yes-already">${ic("heart")} ${esc(t("film.votes"))}: ${esc(listFmt(votes))}</p>` : "",
      vetoes.length ? `<p>${ic("ban")} ${esc(t("film.vetoedBy"))}: ${esc(listFmt(vetoes))}</p>` : "",
      f.seenBy.length ? `<p>${ic("eye")} ${esc(t("film.seenBy"))}: ${fanLine(f.seenBy)}</p>` : "",
      f.watched ? `<p>${ic("check")} ${esc(t("film.watched"))}</p>` : "",
    ].filter(Boolean).join("");
    const voted = state.me && f.votes.includes(state.me);
    const vetoed = state.me && f.vetoes.includes(state.me);
    const isMatch = $("#film-dialog").classList.contains("is-match");
    $("#fd-actions").innerHTML = `
      ${isMatch && inDemo() ? `<button class="btn primary" id="fd-create">${esc(t("demo.cta"))}</button>` : ""}
      ${isMatch ? `<button class="btn" id="fd-share-match">${ic("share")} ${esc(t("share.match"))}</button>` : ""}
      ${isMatch && !f.watched ? `<button class="btn ${inDemo() ? "" : "primary"}" data-watched="${esc(k)}">${ic("play")} ${esc(t("film.watch"))}</button>` : ""}
      ${isMatch ? "" : `<button class="btn ${voted ? "on" : "primary"}" data-vote="${esc(k)}">${ic("heart")} ${esc(t(voted ? "film.unvote" : "film.vote"))}</button>`}
      ${isMatch ? "" : `<button class="btn" data-veto="${esc(k)}">${ic(vetoed ? "undo" : "ban")} ${esc(t(vetoed ? "film.unveto" : "film.veto"))}</button>`}
      ${f.watched || isMatch ? "" : `<button class="btn" data-watched="${esc(k)}" title="${esc(t("film.watchTitle"))}">${ic("play")} ${esc(t("film.watch"))}</button>`}
      ${isMatch ? "" : `<button class="btn" data-share="${esc(k)}">${ic("share")} ${esc(t("film.share"))}</button>`}
      <a class="btn ghost" href="${filmUrl({ ...f, s: m?.s || f.s })}" target="_blank" rel="noopener">Letterboxd ${ic("out")}</a>
      ${again ? `<button class="btn" id="fd-again">${ic("dice")} ${esc(t("film.again"))}</button>` : ""}`;
    const sims = m?.sim || [];
    if (sims.length) {
      const owners = new Map(aggregate().map((x) => [x.k, x.who]));
      $("#fd-similar").innerHTML = `<h4>${esc(t("film.similar"))}</h4><div class="sim-list">` + sims.map((s) => {
        const sk = filmKey(s.n, s.y);
        const sw = (owners.get(sk) || []).map(memberName).filter(Boolean);
        return `<a href="https://letterboxd.com/film/${esc(s.s)}/" target="_blank" rel="noopener" class="sim">
          <div class="poster"><div class="ph">${esc(s.n)}</div><img loading="lazy" src="/api/poster?slug=${encodeURIComponent(s.s)}" alt="" onerror="this.remove()" onload="this.classList.add('in');this.previousElementSibling&&this.previousElementSibling.remove()"></div>
          <span>${esc(s.n)}</span>${sw.length ? `<br><span class="pill green">${esc(sw.join(", "))}</span>` : ""}</a>`;
      }).join("") + `</div>`;
    }
  };
  fill();
  d.dataset.fill = "1";
  d._fill = fill;
  if (!d.open) d.showModal();
  if (!metaCache.has(k)) { await ensureMeta([base]); if (d.open) fill(); }
  if (!whereCache.has(k)) { await ensureWhere([base]); if (d.open) fill(); }
}

// ---------- acciones ----------
async function withBusy(btn, fn) {
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.classList.add("busy");
  try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; btn.classList.remove("busy"); btn.innerHTML = label; }
}

$("#create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withBusy(e.submitter || $("#create-form button"), async () => {
    const user = $("#create-user").value.trim();
    if (!user) return $("#create-user").focus();
    const room = await api("/rooms", { method: "POST", body: { name: t("room.defaultName") } });
    if (user) {
      // te añadimos directamente: un paso menos
      try {
        const { member } = await api(`/rooms/${room.id}/members`, { method: "POST", body: { input: user } });
        setMyUsername(member.username);
        localStorage.setItem("me:" + room.id, member.id);
      } catch (err) { toast(err.message, true); }
    }
    history.pushState(null, "", `/r/${room.id}`);
    await openRoom(room.id);
    if (state.me) $("#invite-dialog").showModal();
  });
});

async function addMember(input, { asMe = false } = {}) {
  const { room, member } = await roomApi("/members", { method: "POST", body: { input } });
  // la primera persona que añades sin haber elegido quién eres, eres tú
  if (asMe || (!state.me && (!myUsername() || myUsername() === member.username))) {
    state.me = member.id;
    localStorage.setItem("me:" + room.id, member.id);
    setMyUsername(member.username);
  }
  state.animateNext = true;
  setRoom(room);
  return member;
}

// ---------- 👋 bienvenida: entrar a la sala desde el enlace ----------
let welcomeMode = "name";
function setWelcomeMode(mode) {
  welcomeMode = mode;
  const lb = mode === "lb";
  const input = $("#welcome-user");
  input.placeholder = t(lb ? "welcome.userPh" : "start.namePh");
  input.setAttribute("aria-label", input.placeholder);
  input.autocomplete = lb ? "username" : "given-name";
  input.autocapitalize = lb ? "off" : "words";
  input.maxLength = lb ? 200 : 30;
  input.value = lb ? myUsername() : localStorage.getItem("myName") || "";
  $("#welcome-mode").textContent = t(lb ? "welcome.useName" : "welcome.useLb");
}

function openWelcome() {
  const room = state.room;
  const d = $("#welcome-dialog");
  const names = room.members.map((m) => m.name);
  $("#welcome-title").textContent = room.name;
  $("#welcome-who").innerHTML = names.length
    ? `<span class="people-avatars">${room.members.slice(0, 5).map((m) => avatarHtml(m, "small")).join("")}</span> ${esc(t(names.length === 1 ? "welcome.whoOne" : "welcome.whoMany", { names: listFmt(names.slice(0, 4)) + (names.length > 4 ? ` +${names.length - 4}` : "") }))}`
    : esc(t("welcome.first"));
  const u = myUsername();
  const known = u && !room.members.some((m) => m.username === u);
  $("#welcome-quick").innerHTML = known ? `<button class="btn primary big" id="welcome-me">${esc(t("welcome.joinAs", { user: u }))}</button><p class="muted small center">${esc(t("welcome.orOther"))}</p>` : "";
  $("#welcome-go").classList.toggle("primary", !known);
  setWelcomeMode("name");
  $("#welcome-pick").innerHTML = room.members.length
    ? `<p class="muted small">${esc(t("welcome.alreadyIn"))}</p><div class="chips">${room.members.map((m) =>
      `<button class="chip" data-iam="${m.id}">${avatarHtml(m, "tiny")} ${esc(m.name)}</button>`).join("")}</div>`
    : "";
  if (!d.open) d.showModal();
  if (!known && !isTouch()) $("#welcome-user").focus();
}

function becomeMember(id) {
  state.me = id;
  localStorage.setItem("me:" + state.room.id, id);
  setMyUsername(memberById(id)?.username);
  $("#welcome-dialog").close();
  render();
  toast(t("toast.hello", { name: memberName(id) }));
  autoMatch();
}

async function joinFromWelcome(btn, input) {
  await withBusy(btn, async () => {
    const member = await addMember(input, { asMe: true });
    $("#welcome-dialog").close();
    $("#welcome-user").value = "";
    toast(t("toast.joined", { name: member.name, n: member.films.length }));
    autoMatch();
  });
}

$("#welcome-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#welcome-user").value.trim();
  if (!v) return $("#welcome-user").focus();
  if (welcomeMode === "lb") return joinFromWelcome($("#welcome-go"), v);
  withBusy($("#welcome-go"), async () => {
    const id = state.room.id;
    const member = await joinQuick(id, v);
    state.me = member.id;
    state.animateNext = true;
    setRoom(await api(`/rooms/${id}`));
    $("#welcome-dialog").close();
    toast(t("toast.hello", { name: v }));
    autoMatch();
  });
});
$("#welcome-dialog").addEventListener("click", (e) => {
  const me = e.target.closest("#welcome-me");
  if (me) return joinFromWelcome(me, myUsername());
  const pick = e.target.closest("[data-iam]");
  if (pick) return becomeMember(pick.dataset.iam);
  if (e.target.closest("#welcome-skip")) { sessionStorage.setItem("skipWelcome:" + state.room.id, "1"); $("#welcome-dialog").close(); }
  if (e.target.closest("#welcome-mode")) { setWelcomeMode(welcomeMode === "lb" ? "name" : "lb"); $("#welcome-user").focus(); }
});

// ---------- 👥 personas ----------
function openPeople(zip = false) {
  renderPeople();
  $("#csv-details").open = zip;
  $("#people-dialog").showModal();
  if (zip) $("#csv-file").focus();
}
$("#people-btn").addEventListener("click", () => openPeople());

$("#add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withBusy($("#add-btn"), async () => {
    const member = await addMember($("#add-input").value);
    $("#add-input").value = "";
    toast(t("toast.added", { name: member.name, n: member.films.length }));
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
    if (!body.username && !body.name) throw new Error(t("people.csvNeedName"));
    const { room, member } = await roomApi("/members/csv", { method: "POST", body });
    $("#csv-form").reset();
    if (!state.me) { state.me = member.id; localStorage.setItem("me:" + room.id, member.id); setMyUsername(member.username); }
    setRoom(room);
    toast(t("toast.imported", { name: member.name, n: member.films.length, seen: member.seen?.length || 0 }));
  });
});

$("#people-dialog").addEventListener("click", async (e) => {
  if (e.target.closest("#open-zip")) { $("#csv-details").open = true; $("#csv-file").click(); return; }
  if (e.target.closest("#hide-nudge")) { localStorage.setItem("nudgeZip", "no"); renderPeople(); return; }
  const btn = e.target.closest("button");
  if (!btn) return;
  if (btn.dataset.iam) { becomeMember(btn.dataset.iam); return; }
  if (btn.dataset.remove) {
    if (!confirm(t("people.confirmRemove", { name: memberName(btn.dataset.remove) }))) return;
    try {
      setRoom((await roomApi(`/members/${btn.dataset.remove}`, { method: "DELETE" })).room);
    } catch (err) { toast(err.message, true); }
  }
  if (btn.dataset.refresh) {
    btn.classList.add("spin");
    try {
      const { room, member } = await roomApi(`/members/${btn.dataset.refresh}/refresh`, { method: "POST" });
      setRoom(room);
      toast(t("toast.refreshed", { name: member.name, n: member.films.length }));
    } catch (err) { toast(err.message, true); btn.classList.remove("spin"); }
  }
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

function needMe() {
  if (state.me) return true;
  openWelcome();
  return false;
}

async function filmAction(btn) {
  try {
    if (btn.dataset.vote) {
      if (!needMe()) return true;
      const k = btn.dataset.vote;
      const was = state.room.votes[k]?.includes(state.me);
      if (!was) { state.justVoted = k; if (navigator.vibrate) navigator.vibrate(12); }
      setRoom((await roomApi("/votes", { method: "POST", body: { film: k, voter: state.me } })).room);
    } else if (btn.dataset.veto) {
      if (!needMe()) return true;
      setRoom((await roomApi("/vetoes", { method: "POST", body: { film: btn.dataset.veto, voter: state.me } })).room);
    } else if (btn.dataset.watched) {
      const f = findFilm(btn.dataset.watched);
      const info = f && { n: f.n, y: f.y, s: f.s || metaCache.get(f.k)?.s };
      const wasWatched = state.room.watched.includes(btn.dataset.watched);
      setRoom((await roomApi("/watched", { method: "POST", body: { film: btn.dataset.watched, info } })).room);
      if (!wasWatched && f) toast(t("toast.enjoy", { title: f.n }));
    } else if (btn.dataset.share) {
      const f = findFilm(btn.dataset.share);
      const mine = memberById(state.me)?.seen?.find((x) => x.k === btn.dataset.share);
      if (f) await shareFilm(f, { to: btn.dataset.to || "", rating: Number(btn.dataset.r) || mine?.r || null });
      return true;
    } else if (btn.dataset.extra) {
      const idea = [...state.ideas, ...(state.forYou || [])].find((i) => i.k === btn.dataset.extra);
      if (!idea) return true;
      setRoom((await roomApi("/extras", { method: "POST", body: { film: idea, by: state.me } })).room);
    } else return false;
    return true;
  } catch (err) { toast(err.message, true); return true; }
}

function doAct(act) {
  if (act === "welcome") openWelcome();
  if (act === "invite") inviteFriends();
  if (act === "match") openMatch();
  if (act === "ideas") { state.mode = "ideas"; state.animateNext = true; render(); }
  if (act === "lower") { state.min = Math.max(1, state.min - 1); state.animateNext = true; syncFilterControls(); renderFilms(); }
  if (act === "reset") resetFilters();
}

for (const sel of ["#grid", "#ideas-grid", "#foryou", "#empty", "#summary"]) {
  $(sel).addEventListener("click", async (e) => {
    const act = e.target.closest("[data-act]");
    if (act) return doAct(act.dataset.act);
    const btn = e.target.closest("button");
    if (btn) { await filmAction(btn); return; }
    const poster = e.target.closest("[data-open]");
    if (poster && !e.target.closest("a")) openFilm(poster.dataset.open);
  });
}
$("#grid").addEventListener("keydown", (e) => {
  const poster = e.target.closest("[data-open]");
  if (poster && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openFilm(poster.dataset.open); }
});

$("#film-dialog").addEventListener("click", async (e) => {
  const d = $("#film-dialog");
  if (e.target.closest("#fd-again")) return pickRandom();
  if (e.target.closest("#fd-create")) return leaveDemo();
  if (e.target.closest("#fd-share-match")) return shareMatch(findFilm($("#fd-title").dataset.k)).catch((err) => toast(err.message, true));
  const btn = e.target.closest("button");
  if (btn && !btn.dataset.close && (await filmAction(btn)) && !btn.dataset.share && !btn.dataset.vote) d.close();
  else if (btn?.dataset.vote && d.open) d._fill?.();
});

// hojas: cerrar con ✕ o tocando fuera
for (const d of $$("dialog")) {
  d.addEventListener("click", (e) => {
    if (e.target === d || e.target.closest("[data-close]")) d.close();
  });
}

$("#mode-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || b.dataset.mode === state.mode) return;
  state.mode = b.dataset.mode;
  state.animateNext = true;
  b.scrollIntoView({ inline: "center", block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  render();
  if (state.mode === "ideas" && !state.ideas.length && state.room.members.some((m) => m.films.length)) withBusy($("#similar-btn"), similarIdeas);
});

// ---------- filtros ----------
function syncFilterControls() {
  const n = state.room ? listers() : 0;
  const minHtml = Array.from({ length: Math.max(n, 1) }, (_, i) => i + 1).reverse()
    .map((v) => `<option value="${v}" ${v === state.min ? "selected" : ""}>${esc(v === n && n > 1 ? t("filters.minAll", { n }) : t("filters.minN", { v, n: n || 1 }))}</option>`).join("");
  if ($("#min-select")._h !== minHtml) { $("#min-select").innerHTML = minHtml; $("#min-select")._h = minHtml; }
  $("#min-select").value = String(state.min);
  $("#min-field").classList.toggle("hidden", state.mode !== "common" || n < 2);
  $("#runtime").value = `${state.minRuntime}-${state.maxRuntime}`;
  $("#min-rating").value = String(state.minRating);
  $("#sort").value = state.sort;
  $("#hide-seen").checked = state.hideSeen;
  $("#show-vetoed").checked = state.showVetoed;
  syncPlatformControls();
}

function resetFilters() {
  Object.assign(state, { maxRuntime: 0, minRuntime: 0, genre: "", minRating: 0, hideSeen: true, showVetoed: false, sort: "match", min: state.room?.members.length || 1 });
  localStorage.setItem("platforms", JSON.stringify({ ...platformPrefs(), only: false }));
  state.animateNext = true;
  syncFilterControls();
  renderFilms();
}

/** En ordenador los filtros están siempre a la vista; en móvil, en su hoja. */
function placeFilters() {
  $(desktop.matches ? "#side-filters" : "#filters-home").append($("#filters-body"));
  if (desktop.matches) $("#filters-dialog").close();
  if (state.room) render();
}
desktop.addEventListener("change", placeFilters);
$("#side-reset").addEventListener("click", resetFilters);

$("#filters-btn").addEventListener("click", () => {
  syncFilterControls();
  $("#filters-apply").textContent = t("filters.apply", { n: state.pickPool.length });
  $("#filters-dialog").showModal();
});
$("#filters-apply").addEventListener("click", () => $("#filters-dialog").close());
$("#filters-reset").addEventListener("click", resetFilters);

const onFilter = (sel, fn) => $(sel).addEventListener("change", (e) => { fn(e.target); state.animateNext = true; renderFilms(); });
onFilter("#min-select", (el) => { state.min = Number(el.value); });
onFilter("#runtime", (el) => { const [a, b] = el.value.split("-").map(Number); state.minRuntime = a; state.maxRuntime = b; });
onFilter("#genre", (el) => { state.genre = el.value; });
onFilter("#min-rating", (el) => { state.minRating = Number(el.value); });
onFilter("#sort", (el) => { state.sort = el.value; });
onFilter("#hide-seen", (el) => { state.hideSeen = el.checked; });
onFilter("#show-vetoed", (el) => { state.showVetoed = el.checked; });
let searchTimer;
$("#search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.search = e.target.value; renderFilms(); }, 120);
});

$("#similar-btn").addEventListener("click", (e) => withBusy(e.currentTarget, similarIdeas));
$("#ai-btn").addEventListener("click", (e) => withBusy(e.currentTarget, aiIdeas));
$("#invite-btn").addEventListener("click", inviteFriends);

$("#room-name").addEventListener("click", async () => {
  const name = prompt(t("room.renamePrompt"), state.room.name);
  if (!name || name.trim() === state.room.name) return;
  try { setRoom((await roomApi("", { method: "PATCH", body: { name: name.trim() } })).room); } catch (err) { toast(err.message, true); }
});

// ruleta: entre lo que se ve (o las ideas), ponderada por votos
function pickRandom() {
  const pool = state.mode === "ideas" ? state.ideas.map((i) => decorate({ ...i, who: [] })) : state.pickPool;
  if (!pool.length) { toast(t("toast.noPool"), true); return; }
  const weights = pool.map((f) => 1 + (f.votes?.length || 0) * 2);
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  const f = pool[weights.findIndex((w) => (r -= w) < 0)] || pool[0];
  const d = $("#film-dialog");
  d.classList.remove("roll");
  void d.offsetWidth; // reinicia la animación
  d.classList.add("roll");
  openFilm(f.k, t("film.chosen"), true);
}
$("#random-btn").addEventListener("click", pickRandom);

// ---------- 🔥 Modo match: cada uno desliza en su móvil ----------
const match = { queue: [], current: null };

function skippedKey() { return `skipped:${state.room.id}:${state.me}`; }
function loadSkipped() {
  try { state.skipped = new Set(JSON.parse(localStorage.getItem(skippedKey()) || "[]")); } catch { state.skipped = new Set(); }
}

/** Número estable 0–1 a partir de un texto: toda la sala ve las cartas en el mismo orden. */
function stableRandom(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function buildMatchQueue() {
  const pool = state.mode === "ideas" || state.mode === "foryou" || !state.pickPool.length
    ? aggregate().map(decorate).filter((f) => !f.watched && !(state.hideSeen && f.seenBy.length))
    : state.pickPool;
  const n = listers();
  return pool
    .filter((f) => !f.votes.includes(state.me) && !f.vetoes.length && !state.skipped.has(f.k))
    .map((f) => ({ f, w: f.who.length * 3 + f.votes.length * 4 + (n > 1 && f.who.length === n ? 5 : 0) + stableRandom(state.room.id + f.k) * 3 }))
    .sort((a, b) => b.w - a.w)
    .map((x) => x.f);
}

/** Al entrar vamos directos al match. Una vez por visita, y solo si ya hay con quién hacerlo. */
function autoMatch() {
  if (state.autoMatched || !state.me || !state.room || state.room.members.length < 2 || $("dialog[open]")) return;
  loadSkipped();
  if (!buildMatchQueue().length) return;
  state.autoMatched = true;
  openMatch();
}

async function openMatch() {
  if (!needMe()) return;
  // datos frescos: así ves quién ya ha dicho que sí
  try {
    const room = await api(`/rooms/${state.room.id}?since=${state.room.updatedAt}`, { have: true });
    if (!room.unchanged) setRoom(room);
  } catch { /* seguimos con lo que hay */ }
  loadSkipped();
  match.queue = buildMatchQueue();
  $("#match-dialog").showModal();
  startPolling(); // ahora, con la ventana abierta, para usar el ritmo rápido
  nextMatchCard();
}

function nextMatchCard() {
  match.current = match.queue.shift() || null;
  const card = $("#match-card");
  card.style.transform = "";
  card.classList.remove("fly-left", "fly-right", "fly-down", "enter");
  if (!match.current) {
    card.innerHTML = `<div class="match-empty">${esc(t("match.done"))}<br><span class="muted small">${esc(t("match.doneHelp"))}</span></div>`;
    $("#match-progress").textContent = "";
    return;
  }
  queueMeta([match.current, ...match.queue.slice(0, 6)]);
  queueWhere([match.current, ...match.queue.slice(0, 6)]);
  renderMatchCard();
  void card.offsetWidth;
  card.classList.add("enter");
}

function renderMatchCard() {
  const f = match.current;
  if (!f) return;
  const m = metaCache.get(f.k);
  const others = f.votes.filter((id) => id !== state.me).map(memberName).filter(Boolean);
  $("#match-progress").textContent = inDemo() && !match.started ? t("demo.hello") : t("match.left", { n: match.queue.length + 1 });
  const html = `
    <div class="poster"${m?.p ? ` style="--p:url('${esc(m.p.replace(/['"()\\]/g, (c) => "%" + c.charCodeAt(0).toString(16)))}')"` : ""}>${cardPosterHtml(f)}</div>
    <div class="match-info">
      <h3>${esc(titleOf(f))} ${f.y ? `<small class="muted">${f.y}</small>` : ""}</h3>
      <p class="muted small">${[m?.r && fmtRuntime(m.r), m?.rt && `★ ${m.rt.toFixed(1)}`, (m?.g || []).slice(0, 3).map(genreName).join(", "), m?.d?.[0]].filter(Boolean).map(esc).join(" · ")}</p>
      ${f.who.length && listers() > 1 ? `<p class="small">${esc(t("film.wantIt"))}: ${esc(listFmt(f.who.map(memberName).filter(Boolean)))} (${f.who.length}/${listers()})</p>` : ""}
      ${others.length ? `<p class="small yes-already">${ic("heart")} ${esc(t("match.alreadyYes"))}: ${esc(listFmt(others))}</p>` : ""}
      ${providersHtml(f.k, 6)}
      ${seenHtml(f)}
    </div>
    <span class="stamp yes">${esc(t("match.stampYes"))}</span><span class="stamp no">${esc(t("match.stampNo"))}</span>`;
  const card = $("#match-card");
  if (card._h !== html) { card.innerHTML = html; card._h = html; }
}

async function matchAnswer(kind) {
  const f = match.current;
  if (!f) return;
  const card = $("#match-card");
  card.classList.remove("enter");
  card.classList.add(kind === "yes" ? "fly-right" : kind === "veto" ? "fly-down" : "fly-left");
  if (kind === "yes" && navigator.vibrate) navigator.vibrate(15);
  match.current = null; // evita dobles respuestas
  match.started = true;
  setTimeout(() => { if ($("#match-dialog").open) nextMatchCard(); }, reduceMotion ? 0 : 220);
  try {
    if (kind === "yes") setRoom((await roomApi("/votes", { method: "POST", body: { film: f.k, voter: state.me } })).room);
    else if (kind === "veto") setRoom((await roomApi("/vetoes", { method: "POST", body: { film: f.k, voter: state.me } })).room);
    else {
      state.skipped.add(f.k);
      localStorage.setItem(skippedKey(), JSON.stringify([...state.skipped].slice(-2000)));
    }
  } catch (err) { toast(err.message, true); }
}

function confetti() {
  if (reduceMotion) return;
  const box = $("#confetti");
  const colors = ["#ffd24a", "#ff4b3e", "#fff4df"];
  box.innerHTML = Array.from({ length: 36 }, (_, i) => {
    const a = (Math.PI * 2 * i) / 36 + Math.random() * 0.3;
    const d = 140 + Math.random() * 180;
    return `<i style="--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d - 120}px;--r:${Math.random() * 720 - 360}deg;background:${colors[i % colors.length]};animation-delay:${Math.random() * 80}ms"></i>`;
  }).join("");
  // como "popover" va por encima de la ficha (que es modal)
  try { if (box.matches(":popover-open")) box.hidePopover(); box.showPopover(); } catch { /* navegador antiguo */ }
  box.classList.remove("go");
  void box.offsetWidth;
  box.classList.add("go");
  setTimeout(() => { box.classList.remove("go"); box.innerHTML = ""; try { box.hidePopover(); } catch { /* */ } }, 1800);
}

function showMatch(f) {
  if ($("#match-dialog").open) $("#match-dialog").close();
  $("#film-dialog").classList.add("is-match");
  openFilm(f.k, t("match.itsAMatch"));
  requestAnimationFrame(confetti);
  if (navigator.vibrate) navigator.vibrate([20, 60, 20]);
}

$("#match-btn").addEventListener("click", openMatch);
$("#match-list").addEventListener("click", () => $("#match-dialog").close());
$("#match-yes").addEventListener("click", () => matchAnswer("yes"));
$("#match-no").addEventListener("click", () => matchAnswer("no"));
$("#match-veto").addEventListener("click", () => matchAnswer("veto"));
$("#film-dialog").addEventListener("close", () => $("#film-dialog").classList.remove("is-match", "roll"));
document.addEventListener("keydown", (e) => {
  if (!$("#match-dialog").open) return;
  lastActivity = Date.now();
  if (e.key === "ArrowRight") matchAnswer("yes");
  if (e.key === "ArrowLeft") matchAnswer("no");
  if (e.key === "ArrowDown") matchAnswer("veto");
});
/** Deslizar una carta con el dedo o el ratón. */
function swipeable(card, ready, answer) {
  let x0 = null;
  let y0 = null;
  card.addEventListener("pointerdown", (e) => {
    if (!ready() || e.target.closest("button")) return;
    x0 = e.clientX; y0 = e.clientY;
    card.setPointerCapture(e.pointerId);
    card.classList.add("dragging");
  });
  card.addEventListener("pointermove", (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0;
    const dy = Math.max(0, e.clientY - y0) * 0.3;
    card.style.transform = `translate(${dx}px, ${dy}px) rotate(${dx / 18}deg)`;
    card.dataset.hint = dx > 60 ? "yes" : dx < -60 ? "no" : "";
    card.style.setProperty("--p", Math.min(1, Math.abs(dx) / 110).toFixed(2));
  });
  const end = (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0;
    x0 = null;
    card.classList.remove("dragging");
    card.dataset.hint = "";
    card.style.removeProperty("--p");
    if (dx > 90) answer("yes");
    else if (dx < -90) answer("no");
    else card.style.transform = "";
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", () => { x0 = null; card.classList.remove("dragging"); card.dataset.hint = ""; card.style.transform = ""; });
}
swipeable($("#match-card"), () => match.current, matchAnswer);
swipeable($("#intro-card"), () => introDeck().length && !introBusy, introAnswer);
document.addEventListener("keydown", (e) => {
  if ($("#home").classList.contains("hidden") || $("dialog[open]")) return;
  if (e.key === "ArrowRight") introAnswer("yes");
  if (e.key === "ArrowLeft") introAnswer("no");
});

// ---------- selector de plataformas y país ----------
function syncPlatformControls() {
  const p = platformPrefs();
  $("#only-platforms-label").classList.toggle("hidden", !p.ids.length);
  $("#only-platforms").checked = p.only && p.ids.length > 0;
  $("#platforms-btn").textContent = p.ids.length ? t("platforms.btnN", { n: p.ids.length, country: country() }) : t("platforms.btn", { country: country() });
}
function renderPlatformList(c, ids) {
  $("#platforms-list").innerHTML = platformsFor(c).map((x) =>
    `<label class="platform"><input type="checkbox" value="${x.id}" ${ids.includes(x.id) ? "checked" : ""}> ${esc(x.name)}</label>`).join("");
}
$("#platforms-btn").addEventListener("click", () => {
  const p = platformPrefs();
  $("#country").innerHTML = COUNTRIES.map((c) => `<option value="${c}" ${c === country() ? "selected" : ""}>${esc(countryName(c))}</option>`).join("");
  renderPlatformList(country(), p.ids);
  $("#platforms-free").checked = p.free;
  $("#platforms-dialog").showModal();
});
$("#country").addEventListener("change", (e) => {
  const ids = $$("#platforms-list input:checked").map((i) => i.value);
  renderPlatformList(e.target.value, ids);
});
$("#platforms-save").addEventListener("click", () => {
  const c = $("#country").value;
  const ids = $$("#platforms-list input:checked").map((i) => i.value);
  if (c !== country()) {
    localStorage.setItem("country", c);
    whereCache.clear(); whereFailed.clear(); whereQueue = [];
    persistWhere();
  }
  localStorage.setItem("platforms", JSON.stringify({ ids, free: $("#platforms-free").checked, only: ids.length > 0 }));
  $("#platforms-dialog").close();
  syncPlatformControls();
  if (state.room) { state.animateNext = true; render(); }
  if (ids.length) toast(t("toast.platforms"));
});
$("#only-platforms").addEventListener("change", (e) => {
  localStorage.setItem("platforms", JSON.stringify({ ...platformPrefs(), only: e.target.checked }));
  state.animateNext = true;
  if (state.room) renderFilms();
});

// ---------- idioma ----------
function refreshTexts() {
  applyI18n();
  $$(".lang-switch button").forEach((b) => b.classList.toggle("on", b.dataset.lang === lang()));
  syncPlatformControls();
  if (state.room) { syncFilterControls(); render(); } else showHome();
}
$$(".lang-switch button").forEach((b) => b.addEventListener("click", () => { setLang(b.dataset.lang); refreshTexts(); }));

window.addEventListener("popstate", route);
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='/']");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); history.pushState(null, "", a.getAttribute("href")); route(); }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.room) { lastActivity = Date.now(); clearTimeout(pollTimer); poll(); }
});

placeFilters();
applyI18n();
$$(".lang-switch button").forEach((b) => b.classList.toggle("on", b.dataset.lang === lang()));
syncPlatformControls();
route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
