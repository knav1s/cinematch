// Sala de ejemplo: vive solo en el navegador, para probar la app sin tener Letterboxd.
// Las fichas, carteles y plataformas sí son reales (se piden al servidor como en cualquier sala).
const FILMS = {
  jp: ["jurassic-park", "Jurassic Park", 1993], par: ["parasite-2019", "Parasite", 2019], int: ["interstellar", "Interstellar", 2014],
  bttf: ["back-to-the-future", "Back to the Future", 1985], pulp: ["pulp-fiction", "Pulp Fiction", 1994], shi: ["the-shining", "The Shining", 1980],
  bar: ["barbie", "Barbie", 2023], dune: ["dune-part-two", "Dune: Part Two", 2024], mat: ["the-matrix", "The Matrix", 1999],
  lll: ["la-la-land", "La La Land", 2016], spi: ["spirited-away", "Spirited Away", 2001], bud: ["the-grand-budapest-hotel", "The Grand Budapest Hotel", 2014],
  ali: ["alien", "Alien", 1979], get: ["get-out-2017", "Get Out", 2017], tru: ["the-truman-show", "The Truman Show", 1998],
  whi: ["whiplash-2014", "Whiplash", 2014], her: ["her", "Her", 2013], mad: ["mad-max-fury-road", "Mad Max: Fury Road", 2015],
  tit: ["titanic-1997", "Titanic", 1997], fig: ["fight-club", "Fight Club", 1999], psy: ["psycho", "Psycho", 1960], jaw: ["jaws", "Jaws", 1975],
};
const ALL = ["jp", "par", "int", "bttf", "pulp", "shi", "bar", "dune", "mat", "lll"];

export function createDemo(filmKey, names) {
  const film = (id) => { const [s, n, y] = FILMS[id]; return { k: filmKey(n, y), s, n, y }; };
  const seen = (list) => list.map(([id, r, l]) => ({ ...film(id), r, ...(l ? { l: 1 } : {}) }));
  const person = (id, name, own, watched) => ({ id, rev: 1, name, source: "demo", films: [...ALL, ...own].map(film), seen: seen(watched), seenAt: Date.now(), syncedAt: Date.now() });
  const k = (id) => film(id).k;
  const room = {
    id: "demo", name: names.room, createdAt: Date.now(), updatedAt: 1,
    members: [
      person("demo-me", names.me, ["spi", "ali"], [["tit", 4], ["fig", 4.5, 1], ["psy", 3]]),
      person("demo-a", "Marta", ["bud", "tru"], [["tit", 2], ["fig", 4.5, 1], ["her", 5, 1], ["whi", 4.5, 1]]),
      person("demo-b", "Leo", ["get", "spi"], [["fig", 4, 1], ["mad", 5, 1], ["whi", 5, 1], ["jaw", 4]]),
    ],
    // Marta y Leo ya han pasado por aquí: basta con que tú digas que sí a una de estas
    votes: { [k("jp")]: ["demo-a", "demo-b"], [k("bttf")]: ["demo-b", "demo-a"], [k("pulp")]: ["demo-a"], [k("dune")]: ["demo-b"], [k("int")]: ["demo-a", "demo-b"], [k("mat")]: ["demo-b"] },
    vetoes: {}, extras: {}, watched: [], history: [],
  };
  const toggle = (map, key, id) => {
    const list = map[key] || [];
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    if (next.length) map[key] = next; else delete map[key];
    return !list.includes(id);
  };

  /** Hace de servidor para /rooms/demo/... Devuelve null si esa acción no existe en la demo. */
  return (path, { method = "GET", body = {} } = {}) => {
    const [sub, id] = path.replace(/\?.*/, "").split("/").slice(3);
    if (!sub && method === "GET" && path.includes("since=")) return { unchanged: true, updatedAt: room.updatedAt };
    if (sub === "votes") { if (toggle(room.votes, body.film, body.voter)) dropMark(room.vetoes, body); }
    else if (sub === "vetoes") { if (toggle(room.vetoes, body.film, body.voter)) dropMark(room.votes, body); }
    else if (sub === "extras") { if (room.extras[body.film.k]) delete room.extras[body.film.k]; else room.extras[body.film.k] = body.film; }
    else if (sub === "watched") {
      const i = room.watched.indexOf(body.film);
      if (i >= 0) { room.watched.splice(i, 1); room.history = room.history.filter((h) => h.k !== body.film); }
      else { room.watched.push(body.film); if (body.info) room.history.unshift({ k: body.film, ...body.info, at: Date.now() }); }
    } else if (!sub && method === "PATCH") room.name = body.name || room.name;
    else if (sub || id) return null;
    if (method !== "GET") room.updatedAt++;
    const copy = structuredClone(room);
    return method === "GET" ? copy : { room: copy };
  };
}

function dropMark(map, { film, voter }) {
  if (!map[film]) return;
  map[film] = map[film].filter((x) => x !== voter);
  if (!map[film].length) delete map[film];
}
