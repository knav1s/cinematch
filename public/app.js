const $ = (s) => document.querySelector(s);
const COLORS = ["#f5a524", "#2fcf6f", "#3fb5f0", "#e5484d", "#b07cff", "#ff7ab6", "#4dd4c4", "#e8d04b", "#ff8a4c", "#8fd14f", "#7aa7ff", "#d9a0ff"];
const POLL_MS = 15000;

const state = {
  room: null,
  mode: "common",
  min: null,
  search: "",
  sort: "match",
  hideWatched: true,
  me: null,
  pickPool: [],
};

// ---------- utilidades ----------
const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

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
  const p = new URLSearchParams();
  if (f.s) p.set("slug", f.s);
  p.set("name", f.n);
  if (f.y) p.set("year", f.y);
  return "/api/poster?" + p;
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
  return [...map.values()];
}

function filtered() {
  const room = state.room;
  const watched = new Set(room.watched || []);
  const q = state.search.trim().toLowerCase();
  let list = aggregate().map((f) => ({ ...f, votes: room.votes[f.k] || [], watched: watched.has(f.k) }));
  if (state.mode === "common") list = list.filter((f) => f.who.length >= state.min);
  if (state.mode === "votes") list = list.filter((f) => f.votes.length);
  if (state.hideWatched) list = list.filter((f) => !f.watched);
  if (q) list = list.filter((f) => f.n.toLowerCase().includes(q) || String(f.y || "").includes(q));
  const byTitle = (a, b) => a.n.localeCompare(b.n, "es");
  const sorters = {
    match: (a, b) => b.who.length - a.who.length || b.votes.length - a.votes.length || byTitle(a, b),
    votes: (a, b) => b.votes.length - a.votes.length || b.who.length - a.who.length || byTitle(a, b),
    title: byTitle,
    new: (a, b) => (b.y || 0) - (a.y || 0) || byTitle(a, b),
    old: (a, b) => (a.y || 9999) - (b.y || 9999) || byTitle(a, b),
  };
  return list.sort(sorters[state.sort]);
}

// ---------- render ----------
function render() {
  const room = state.room;
  const n = room.members.length;
  document.title = `${room.name} · CineMatch`;
  $("#room-name").textContent = room.name;
  $("#member-count").textContent = n ? `(${n})` : "";

  // miembros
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

  // mínimo de coincidencias
  $("#min-select").innerHTML = Array.from({ length: Math.max(n, 1) }, (_, i) => i + 1).reverse()
    .map((v) => `<option value="${v}" ${v === state.min ? "selected" : ""}>${v === n && n > 1 ? `Todos (${v})` : `${v} de ${n || 1}`}</option>`).join("");
  $(".min-label").classList.toggle("hidden", state.mode !== "common" || n < 2);
  document.querySelectorAll("#mode-seg button").forEach((b) => b.classList.toggle("active", b.dataset.mode === state.mode));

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

function renderFilms() {
  const room = state.room;
  const n = room.members.length;
  const list = filtered();
  state.pickPool = list;
  const memberById = Object.fromEntries(room.members.map((m) => [m.id, m]));

  if (!n) {
    $("#summary").innerHTML = "";
    $("#grid").innerHTML = "";
    $("#empty").classList.remove("hidden");
    $("#empty").innerHTML = "👋 Añade al menos un perfil de Letterboxd para empezar.<br>Cuantas más personas, más interesante.";
    return;
  }

  const total = aggregate();
  const allCommon = n > 1 ? total.filter((f) => f.who.length === n).length : total.length;
  $("#summary").innerHTML = n > 1
    ? `<b>${allCommon}</b> películas en la watchlist de todos · <b>${total.length}</b> distintas en total · mostrando <b>${list.length}</b>`
    : `Mostrando <b>${list.length}</b> películas. Añade a más gente para ver coincidencias.`;

  $("#empty").classList.toggle("hidden", list.length > 0);
  if (!list.length) {
    $("#empty").innerHTML = state.mode === "votes" ? "Nadie ha votado todavía. Pulsa ★ en las películas que te apetezcan."
      : "No hay coincidencias con estos filtros. Prueba a bajar el mínimo de personas.";
  }

  const LIMIT = 400;
  $("#grid").innerHTML = list.slice(0, LIMIT).map((f) => {
    const voted = state.me && f.votes.includes(state.me);
    const all = n > 1 && f.who.length === n;
    return `
    <article class="card ${f.watched ? "watched" : ""}">
      <div class="poster">
        <div class="ph">${esc(f.n)}</div>
        <img loading="lazy" src="${posterUrl(f)}" alt="${esc(f.n)}" onerror="this.remove()" onload="this.previousElementSibling.remove()">
        ${n > 1 ? `<span class="badge ${all ? "all" : ""}">${f.who.length}/${n}</span>` : ""}
        <div class="actions">
          <a href="${filmUrl(f)}" target="_blank" rel="noopener" title="Ver en Letterboxd">↗</a>
          <button data-watched="${esc(f.k)}" title="${f.watched ? "Desmarcar" : "Marcar como vista por el grupo"}">${f.watched ? "↺" : "✓"}</button>
        </div>
      </div>
      <div class="title">${esc(f.n)} ${f.y ? `<small>${f.y}</small>` : ""}</div>
      <div class="meta">
        <div class="who">${f.who.map((id) => memberById[id]).filter(Boolean).map((m) => avatarHtml(m, true)).join("")}</div>
        <button class="vote ${voted ? "on" : ""}" data-vote="${esc(f.k)}" title="${f.votes.map((id) => memberById[id]?.name).filter(Boolean).join(", ") || "Votar"}">★ ${f.votes.length || ""}</button>
      </div>
    </article>`;
  }).join("") + (list.length > LIMIT ? `<p class="muted">…y ${list.length - LIMIT} más. Usa el buscador o sube el mínimo.</p>` : "");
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
    const m = state.room.members.find((x) => x.id === btn.dataset.remove);
    if (!confirm(`¿Quitar a ${m?.name} de la sala?`)) return;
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

$("#grid").addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  const rid = state.room.id;
  try {
    if (btn.dataset.vote) {
      if (!state.me) { toast("Primero elige quién eres (panel de la izquierda).", true); $("#whoami").focus(); return; }
      setRoom((await api(`/rooms/${rid}/votes`, { method: "POST", body: { film: btn.dataset.vote, voter: state.me } })).room);
    }
    if (btn.dataset.watched) setRoom((await api(`/rooms/${rid}/watched`, { method: "POST", body: { film: btn.dataset.watched } })).room);
  } catch (err) { toast(err.message, true); }
});

$("#mode-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  state.mode = b.dataset.mode;
  render();
});
$("#min-select").addEventListener("change", (e) => { state.min = Number(e.target.value); renderFilms(); });
$("#search").addEventListener("input", (e) => { state.search = e.target.value; renderFilms(); });
$("#sort").addEventListener("change", (e) => { state.sort = e.target.value; renderFilms(); });
$("#hide-watched").addEventListener("change", (e) => { state.hideWatched = e.target.checked; renderFilms(); });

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

// ruleta: ponderada por votos (cada voto suma una "papeleta")
function pickRandom() {
  const pool = state.pickPool;
  if (!pool.length) { toast("No hay películas en la lista actual.", true); return; }
  const weights = pool.map((f) => 1 + f.votes.length * 2);
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  const f = pool[weights.findIndex((w) => (r -= w) < 0)] || pool[0];
  const names = f.who.map((id) => state.room.members.find((m) => m.id === id)?.name).filter(Boolean);
  $("#pick-title").textContent = f.n + (f.y ? ` (${f.y})` : "");
  $("#pick-who").textContent = `En la watchlist de: ${names.join(", ")}` + (f.votes.length ? ` · ★ ${f.votes.length}` : "");
  $("#pick-poster").src = posterUrl(f);
  $("#pick-link").href = filmUrl(f);
  const d = $("#pick-dialog");
  if (!d.open) d.showModal();
}
$("#random-btn").addEventListener("click", pickRandom);
$("#pick-again").addEventListener("click", pickRandom);
$("#pick-close").addEventListener("click", () => $("#pick-dialog").close());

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
