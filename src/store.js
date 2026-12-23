// Almacenamiento de salas en Cloudflare D1 (SQLite).
// Plan gratuito: 100.000 filas escritas y 5 millones leídas al día.
// Cada voto/veto es una fila propia: dos personas votando a la vez ya no se pisan.

export const ROOM_TTL_MS = 90 * 24 * 3600 * 1000; // salas sin cambios en 90 días se borran

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS rooms_updated ON rooms (updated_at)`,
  `CREATE TABLE IF NOT EXISTS members (room_id TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (room_id, id))`,
  `CREATE TABLE IF NOT EXISTS marks (room_id TEXT NOT NULL, k TEXT NOT NULL, member_id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (room_id, k, member_id, kind))`,
  `CREATE TABLE IF NOT EXISTS extras (room_id TEXT NOT NULL, k TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (room_id, k))`,
  `CREATE TABLE IF NOT EXISTS watched (room_id TEXT NOT NULL, k TEXT NOT NULL, data TEXT, at INTEGER NOT NULL, PRIMARY KEY (room_id, k))`,
];
const CHILD_TABLES = ["members", "marks", "extras", "watched"];

let schemaReady = null; // una vez por instancia del Worker
function ensureSchema(db) {
  schemaReady ||= db.batch(SCHEMA.map((sql) => db.prepare(sql)))
    // v2: "rev" de cada persona, para no reenviar sus datos si no han cambiado
    .then(() => db.prepare("ALTER TABLE members ADD COLUMN rev INTEGER NOT NULL DEFAULT 0").run().catch(() => {}))
    .catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

const validId = (id) => /^[a-z0-9]{4,12}$/.test(id || "");

export class Store {
  constructor(env) {
    this.db = env.DB;
    this.kv = env.ROOMS || null; // solo para migrar salas antiguas
  }

  async init() {
    await ensureSchema(this.db);
    return this;
  }

  // ---------- lectura ----------

  /** updated_at de la sala (1 fila leída): para el sondeo "¿ha cambiado algo?". */
  async version(id) {
    if (!validId(id)) return null;
    const row = await this.db.prepare("SELECT updated_at FROM rooms WHERE id = ?").bind(id).first();
    if (row) return row.updated_at;
    return (await this.migrateFromKv(id)) ? this.version(id) : null;
  }

  async roomName(id) {
    if (!validId(id)) return "";
    return (await this.db.prepare("SELECT name FROM rooms WHERE id = ?").bind(id).first())?.name || "";
  }

  async exists(id) {
    return !!(await this.db.prepare("SELECT 1 AS x FROM rooms WHERE id = ?").bind(id).first());
  }

  async memberExists(roomId, memberId) {
    if (!memberId) return false;
    return !!(await this.db.prepare("SELECT 1 AS x FROM members WHERE room_id = ? AND id = ?").bind(roomId, String(memberId)).first());
  }

  /**
   * La sala como texto JSON, sin parsear los datos de cada persona (poca CPU).
   * have: Map id -> rev que el cliente ya tiene; esas personas van como {id, rev, same: 1}.
   */
  async roomJson(id, have = new Map()) {
    if (!validId(id)) return null;
    const q = (sql) => this.db.prepare(sql).bind(id);
    const [roomRes, membersRes, marksRes, extrasRes, watchedRes] = await this.db.batch([
      q("SELECT * FROM rooms WHERE id = ?"),
      q("SELECT id, rev, data FROM members WHERE room_id = ? ORDER BY position"),
      q("SELECT k, member_id, kind FROM marks WHERE room_id = ? ORDER BY at"),
      q("SELECT k, data FROM extras WHERE room_id = ? ORDER BY at"),
      q("SELECT k, data, at FROM watched WHERE room_id = ? ORDER BY at DESC"),
    ]);
    const r = roomRes.results[0];
    if (!r) return (await this.migrateFromKv(id)) ? this.roomJson(id, have) : null;
    const members = membersRes.results.map((m) => {
      const head = `{"id":${JSON.stringify(m.id)},"rev":${Number(m.rev) || 0}`;
      if (m.rev && have.get(m.id) === Number(m.rev)) return head + `,"same":1}`;
      const body = String(m.data).trim();
      return body.length > 2 ? head + "," + body.slice(1) : head + "}";
    });
    const votes = {}, vetoes = {}, extras = {}, watched = [], history = [];
    for (const m of marksRes.results) ((m.kind === "vote" ? votes : vetoes)[m.k] ||= []).push(m.member_id);
    for (const e of extrasRes.results) extras[e.k] = JSON.parse(e.data);
    for (const w of watchedRes.results) {
      watched.push(w.k);
      const info = w.data ? JSON.parse(w.data) : null;
      if (info && info.n) history.push({ k: w.k, ...info, at: w.at });
    }
    const rest = JSON.stringify({ votes, vetoes, extras, watched, history });
    return `{"id":${JSON.stringify(r.id)},"name":${JSON.stringify(r.name)},"createdAt":${r.created_at},"updatedAt":${r.updated_at},` +
      `"members":[${members.join(",")}],` + rest.slice(1);
  }

  /** La sala completa, con la misma forma que usaba la versión con KV. */
  async getRoom(id) {
    if (!validId(id)) return null;
    const q = (sql) => this.db.prepare(sql).bind(id);
    const [roomRes, membersRes, marksRes, extrasRes, watchedRes] = await this.db.batch([
      q("SELECT * FROM rooms WHERE id = ?"),
      q("SELECT id, rev, data FROM members WHERE room_id = ? ORDER BY position"),
      q("SELECT k, member_id, kind FROM marks WHERE room_id = ? ORDER BY at"),
      q("SELECT k, data FROM extras WHERE room_id = ? ORDER BY at"),
      q("SELECT k, data, at FROM watched WHERE room_id = ? ORDER BY at DESC"),
    ]);
    const r = roomRes.results[0];
    if (!r) return (await this.migrateFromKv(id)) ? this.getRoom(id) : null;
    const room = {
      id: r.id, name: r.name, createdAt: r.created_at, updatedAt: r.updated_at,
      members: membersRes.results.map((m) => ({ id: m.id, rev: Number(m.rev) || 0, ...JSON.parse(m.data) })),
      votes: {}, vetoes: {}, extras: {}, watched: [], history: [],
    };
    for (const m of marksRes.results) {
      const map = m.kind === "vote" ? room.votes : room.vetoes;
      (map[m.k] ||= []).push(m.member_id);
    }
    for (const e of extrasRes.results) room.extras[e.k] = JSON.parse(e.data);
    for (const w of watchedRes.results) {
      room.watched.push(w.k);
      const info = w.data ? JSON.parse(w.data) : null;
      if (info && info.n) room.history.push({ k: w.k, ...info, at: w.at });
    }
    return room;
  }

  // ---------- escritura (cada operación toca solo sus filas + la fecha de la sala) ----------

  touch(id, now = Date.now()) {
    return this.db.prepare("UPDATE rooms SET updated_at = ? WHERE id = ?").bind(now, id);
  }

  async createRoom(id, name) {
    const now = Date.now();
    await this.db.prepare("INSERT INTO rooms (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)").bind(id, name, now, now).run();
    if (Math.random() < 0.05) await this.cleanup().catch(() => {});
  }

  async renameRoom(id, name) {
    await this.db.batch([this.db.prepare("UPDATE rooms SET name = ? WHERE id = ?").bind(name, id), this.touch(id)]);
  }

  /** Crea o actualiza una persona (sus películas, vistas, etc. van en un JSON). */
  async saveMember(roomId, member) {
    const { id, rev, same, ...data } = member;
    const now = Date.now();
    await this.db.batch([
      this.db.prepare(
        `INSERT INTO members (room_id, id, position, data, rev) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (room_id, id) DO UPDATE SET data = excluded.data, rev = excluded.rev`,
      ).bind(roomId, id, now, JSON.stringify(data), now),
      this.touch(roomId, now),
    ]);
  }

  async deleteMember(roomId, memberId) {
    await this.db.batch([
      this.db.prepare("DELETE FROM members WHERE room_id = ? AND id = ?").bind(roomId, memberId),
      this.db.prepare("DELETE FROM marks WHERE room_id = ? AND member_id = ?").bind(roomId, memberId),
      this.touch(roomId),
    ]);
  }

  /** Alterna un voto o veto. Votar quita el veto de esa persona en esa peli, y al revés. */
  async toggleMark(roomId, kind, k, memberId) {
    const other = kind === "vote" ? "veto" : "vote";
    const has = await this.db
      .prepare("SELECT 1 AS x FROM marks WHERE room_id = ? AND k = ? AND member_id = ? AND kind = ?")
      .bind(roomId, k, memberId, kind).first();
    const del = (kd) => this.db.prepare("DELETE FROM marks WHERE room_id = ? AND k = ? AND member_id = ? AND kind = ?").bind(roomId, k, memberId, kd);
    await this.db.batch(has
      ? [del(kind), this.touch(roomId)]
      : [
        del(other),
        this.db.prepare("INSERT OR IGNORE INTO marks (room_id, k, member_id, kind, at) VALUES (?, ?, ?, ?, ?)").bind(roomId, k, memberId, kind, Date.now()),
        this.touch(roomId),
      ]);
  }

  async addVotes(roomId, memberId, keys) {
    const now = Date.now();
    await this.db.batch([
      ...keys.map((k) => this.db.prepare("INSERT OR IGNORE INTO marks (room_id, k, member_id, kind, at) VALUES (?, ?, ?, 'vote', ?)").bind(roomId, k, memberId, now)),
      this.touch(roomId),
    ]);
  }

  async toggleExtra(roomId, film, maxExtras = 60) {
    const has = await this.db.prepare("SELECT 1 AS x FROM extras WHERE room_id = ? AND k = ?").bind(roomId, film.k).first();
    if (has) {
      await this.db.batch([this.db.prepare("DELETE FROM extras WHERE room_id = ? AND k = ?").bind(roomId, film.k), this.touch(roomId)]);
      return true;
    }
    const { n } = await this.db.prepare("SELECT COUNT(*) AS n FROM extras WHERE room_id = ?").bind(roomId).first();
    if (n >= maxExtras) return false;
    await this.db.batch([
      this.db.prepare("INSERT OR REPLACE INTO extras (room_id, k, data, at) VALUES (?, ?, ?, ?)").bind(roomId, film.k, JSON.stringify(film), Date.now()),
      this.touch(roomId),
    ]);
    return true;
  }

  async toggleWatched(roomId, k, info) {
    const has = await this.db.prepare("SELECT 1 AS x FROM watched WHERE room_id = ? AND k = ?").bind(roomId, k).first();
    await this.db.batch([
      has
        ? this.db.prepare("DELETE FROM watched WHERE room_id = ? AND k = ?").bind(roomId, k)
        : this.db.prepare("INSERT INTO watched (room_id, k, data, at) VALUES (?, ?, ?, ?)").bind(roomId, k, info ? JSON.stringify(info) : null, Date.now()),
      this.touch(roomId),
    ]);
  }

  /** Borra salas abandonadas (se llama de vez en cuando al crear una sala). */
  async cleanup() {
    const cutoff = Date.now() - ROOM_TTL_MS;
    const old = "SELECT id FROM rooms WHERE updated_at < ?";
    await this.db.batch([
      ...CHILD_TABLES.map((t) => this.db.prepare(`DELETE FROM ${t} WHERE room_id IN (${old})`).bind(cutoff)),
      this.db.prepare("DELETE FROM rooms WHERE updated_at < ?").bind(cutoff),
    ]);
  }

  // ---------- migración desde KV (salas creadas antes de D1) ----------

  async migrateFromKv(id) {
    if (!this.kv) return false;
    const room = await this.kv.get(`room:${id}`, "json").catch(() => null);
    if (!room) return false;
    await this.importRoom(room);
    return true;
  }

  async importRoom(room) {
    const db = this.db;
    const now = Date.now();
    const stmts = [
      db.prepare("INSERT OR IGNORE INTO rooms (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .bind(room.id, room.name || "Noche de cine", room.createdAt || now, room.updatedAt || now),
    ];
    (room.members || []).forEach((m, i) => {
      const { id, ...data } = m;
      stmts.push(db.prepare("INSERT OR IGNORE INTO members (room_id, id, position, data) VALUES (?, ?, ?, ?)").bind(room.id, id, i, JSON.stringify(data)));
    });
    for (const [kind, map] of [["vote", room.votes || {}], ["veto", room.vetoes || {}]]) {
      for (const [k, ids] of Object.entries(map)) {
        for (const mid of ids) stmts.push(db.prepare("INSERT OR IGNORE INTO marks (room_id, k, member_id, kind, at) VALUES (?, ?, ?, ?, ?)").bind(room.id, k, mid, kind, now));
      }
    }
    for (const [k, data] of Object.entries(room.extras || {})) {
      stmts.push(db.prepare("INSERT OR IGNORE INTO extras (room_id, k, data, at) VALUES (?, ?, ?, ?)").bind(room.id, k, JSON.stringify(data), now));
    }
    const hist = new Map((room.history || []).map((h) => [h.k, h]));
    for (const k of room.watched || []) {
      const h = hist.get(k);
      const info = h ? { n: h.n, y: h.y, s: h.s } : null;
      stmts.push(db.prepare("INSERT OR IGNORE INTO watched (room_id, k, data, at) VALUES (?, ?, ?, ?)").bind(room.id, k, info ? JSON.stringify(info) : null, h?.at || now));
    }
    await db.batch(stmts);
  }
}
