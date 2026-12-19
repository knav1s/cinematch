// Servidor falso de Letterboxd para pruebas locales: node test/fake-letterboxd.mjs
import http from "node:http";
const films = (prefix, n) => Array.from({ length: n }, (_, i) => ({ slug: `${prefix}-${i}`, name: `${prefix} ${i}`, year: 2000 + (i % 20) }));
const common = films("Common Film", 10);
const users = { ana: [...common, ...films("Ana Only", 50)], beto: [...common.slice(0, 7), ...films("Beto Only", 5)] };
http.createServer((req, res) => {
  const m = req.url.match(/^\/([a-z0-9_]+)\/(?:watchlist\/page\/(\d+)\/)?$/);
  const film = req.url.match(/^\/film\/([a-z0-9-]+)\/$/);
  if (film) { res.end(`<meta property="og:image" content="https://placehold.co/230x345?text=${film[1]}">`); return; }
  if (!m || !users[m[1]]) { res.statusCode = 404; res.end("nope"); return; }
  const list = users[m[1]];
  if (!m[2]) { res.statusCode = 403; res.end("<title>Just a moment...</title>"); return; }
  const page = Number(m[2]), per = 28, items = list.slice((page - 1) * per, page * per);
  res.end(`<meta property="og:title" content="${m[1].toUpperCase()}’s Watchlist">` + items.map((f) => `<li class="griditem"><div class="react-component" data-component-class="LazyPoster" data-item-name="${f.name} (${f.year})" data-item-slug="${f.slug}"></div></li>`).join("") + (page * per < list.length ? '<a class="next" href="#">Older</a>' : ""));
}).listen(8788, () => console.log("fake letterboxd on 8788"));
