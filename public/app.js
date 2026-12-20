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
  hideWatched: true,
  maxRuntime: 0,
  minRuntime: 0,
  genre: "",
  minRating: 0,
  me: null,
  pickPool: [],
  ideas: [], // última tanda de ideas mostradas
  ideasSeen: new Set(),
};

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
const META_STORE = "filmMeta:v2";
localStorage.removeItem("filmMeta:v1");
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
  renderTimer = setTimeout(() => { if (state.room) renderFilms(); }, 250);
}

/** ¿Pasa los filtros de duración, género y nota? null = aún no lo sabemos. */
function passesMetaFilters(k) {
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
  const prevCount = state.room ? state.room.members.length : null;
  room.vetoes ||= {};
  room.extras ||= {};
  room.watched ||= [];
  state.room = room;
  const n = room.members.length;
  if (state.min === null || prevCount !== n) state.min = Math.max(1, n);
  if (state.me && !room.members.some((m) => m.id === state.me)) state.me = null;
  rememberRoom(room);
  render();
}

let pollTimer;
function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    if (document.hidden || !state.room || document.querySelector("dialog[open]")) return;
    try {
      const room = await api(`/rooms/${state.room.id}`);
      if (room.updatedAt !== state.room.updatedAt) setRoom(room);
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
  };
}

/** Lista según modo, búsqueda y vistas, SIN aplicar los filtros que necesitan fichas. */
function baseList() {
  const q = state.search.trim().toLowerCase();
  let list = aggregate().map(decorate);
  if (state.mode === "common") list = list.filter((f) => f.who.length >= state.min || f.extra);
  if (state.mode === "votes") list = list.filter((f) => f.votes.length);
  if (state.hideWatched) list = list.filter((f) => !f.watched && !f.vetoes.length);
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

const needsMeta = () => state.maxRuntime || state.minRuntime || state.genre || state.minRating || state.sort === "rating" || state.sort === "short";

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
      </div>
      ${m.source === "letterboxd" ? `<button data-refresh="${m.id}" title="Actualizar desde Letterboxd">⟳</button>` : ""}
      <button data-remove="${m.id}" title="Quitar">✕</button>
    </li>`).join("") || `<li class="muted small">Aún no hay nadie. Añade tu usuario de Letterboxd y comparte el enlace de la sala.</li>`;

  $("#whoami").innerHTML = `<option value="">— elige —</option>` +
    room.members.map((m) => `<option value="${m.id}" ${m.id === state.me ? "selected" : ""}>${esc(m.name)}</option>`).join("");

  renderAffinity();

  $("#min-select").innerHTML = Array.from({ length: Math.max(n, 1) }, (_, i) => i + 1).reverse()
    .map((v) => `<option value="${v}" ${v === state.min ? "selected" : ""}>${v === n && n > 1 ? `Todos (${v})` : `${v} de ${n || 1}`}</option>`).join("");
  $(".min-label").classList.toggle("hidden", state.mode !== "common" || n < 2);
  document.querySelectorAll("#mode-seg button").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.mode));
  $("#ideas").classList.toggle("hidden", state.mode !== "ideas");

  renderFilms();
}

function renderAffinity() {
  const ms = state.room.members.filter((m) => m.films.length);
  if (ms.length < 2) { $("#affinity").innerHTML = ""; return; }
  const pairs = [];
  for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
    const a = new Set(ms[i].films.map((f) => f.k));
    const common = ms[j].films.filter((f) => a.has(f.k)).length;
    const union = a.size + ms[j].films.length - common;
    pairs.push({ a: ms[i], b: ms[j], common, pct: union ? Math.round((common / union) * 100) : 0 });
  }
  pairs.sort((x, y) => y.common - x.common);
  $("#affinity").innerHTML = `<h4>Afinidad por parejas</h4>` + pairs.slice(0, 10).map((p) =>
    `<div class="pair"><span>${esc(p.a.name)} & ${esc(p.b.name)}</span><span><b>${p.common}</b> <span class="muted">· ${p.pct}%</span></span></div>`).join("");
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
  const ideasMode = state.mode === "ideas";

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

  const busy = metaProgress.total > 0 && metaProgress.done < metaProgress.total;
  $("#meta-status").classList.toggle("hidden", !(unknown && busy) || ideasMode);
  $("#meta-status").textContent = `Comprobando duración y géneros… ${metaProgress.done}/${metaProgress.total}`;

  if (ideasMode) {
    $("#grid").innerHTML = "";
    $("#empty").classList.add("hidden");
    renderIdeas();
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
  const blocked = new Set([...room.watched, ...Object.keys(room.vetoes)]);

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
    // Solo las que existen de verdad (la IA a veces se inventa cosas) y pasan los filtros
    const ok = items.filter((i) => metaCache.get(i.k) && passesMetaFilters(i.k) === true);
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
async function openFilm(k, kicker = "") {
  const inRoom = aggregate().find((f) => f.k === k);
  const idea = state.ideas.find((i) => i.k === k);
  const f = decorate(inRoom || { ...idea, who: [] });
  const d = $("#film-dialog");
  $("#fd-kicker").textContent = kicker;
  $("#fd-title").textContent = f.n + (f.y ? ` (${f.y})` : "");
  $("#fd-poster").src = posterUrl(f);
  $("#fd-similar").innerHTML = "";
  const fill = () => {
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
      f.watched ? "✓ Ya la habéis visto" : "",
    ].filter(Boolean).join("<br>");
    const voted = state.me && f.votes.includes(state.me);
    $("#fd-actions").innerHTML = `
      <a class="btn ghost" href="${filmUrl({ ...f, s: m?.s || f.s })}" target="_blank" rel="noopener">Ver en Letterboxd ↗</a>
      <button class="btn ${voted ? "" : "primary"}" data-vote="${esc(k)}">${voted ? "Quitar voto" : "★ Votar"}</button>
      <button class="btn" data-veto="${esc(k)}">👎 Vetar</button>
      ${kicker ? `<button class="btn accent" id="fd-again">🎲 Otra</button>` : ""}`;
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
    const room = await api("/rooms", { method: "POST", body: { name: $("#create-name").value } });
    history.pushState(null, "", `/r/${room.id}`);
    route();
  });
});

$("#join-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#join-code").value.trim();
  const id = (v.match(/\/r\/([a-z0-9]+)/i)?.[1] || v).toLowerCase();
  history.pushState(null, "", `/r/${id}`);
  route();
});

$("#add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  await withBusy($("#add-btn"), async () => {
    const { room, member } = await api(`/rooms/${state.room.id}/members`, { method: "POST", body: { input: $("#add-input").value } });
    $("#add-input").value = "";
    if (!state.me) { state.me = member.id; localStorage.setItem("me:" + room.id, member.id); }
    setRoom(room);
    toast(`${member.name}: ${member.films.length} películas cargadas${member.truncated ? " (solo las primeras páginas)" : ""}`);
  });
});

$("#csv-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = $("#csv-file").files[0];
  if (!file) return;
  await withBusy(e.submitter || $("#csv-form button"), async () => {
    const csv = await file.text();
    const { room, member } = await api(`/rooms/${state.room.id}/members/csv`, { method: "POST", body: { name: $("#csv-name").value, csv } });
    $("#csv-form").reset();
    if (!state.me) { state.me = member.id; localStorage.setItem("me:" + room.id, member.id); }
    setRoom(room);
    toast(`${member.name}: ${member.films.length} películas cargadas desde CSV`);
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
      setRoom((await api(`/rooms/${rid}/watched`, { method: "POST", body: { film: btn.dataset.watched } })).room);
    } else if (btn.dataset.extra) {
      const idea = state.ideas.find((i) => i.k === btn.dataset.extra);
      if (!idea) return;
      setRoom((await api(`/rooms/${rid}/extras`, { method: "POST", body: { film: idea, by: state.me } })).room);
    } else return false;
    return true;
  } catch (err) { toast(err.message, true); return true; }
}

for (const sel of ["#grid", "#ideas-grid"]) {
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
  if (btn && (await filmAction(btn))) d.close();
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
  openFilm(f.k, "🎲 La elegida es…");
}
$("#random-btn").addEventListener("click", pickRandom);

window.addEventListener("popstate", route);
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='/']");
  if (a && !e.metaKey && !e.ctrlKey) { e.preventDefault(); history.pushState(null, "", a.getAttribute("href")); route(); }
});
document.addEventListener("visibilitychange", async () => {
  if (!document.hidden && state.room) {
    try { const room = await api(`/rooms/${state.room.id}`); if (room.updatedAt !== state.room.updatedAt) setRoom(room); } catch {}
  }
});

route();
