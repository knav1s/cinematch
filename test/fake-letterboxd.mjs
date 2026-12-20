// Servidor falso de Letterboxd para pruebas locales: node test/fake-letterboxd.mjs
import http from "node:http";
const films = (prefix, n) => Array.from({ length: n }, (_, i) => ({ slug: `${prefix.toLowerCase().replace(/ /g, "-")}-${i}`, name: `${prefix} ${i}`, year: 2000 + (i % 20) }));
const common = films("Common Film", 10);
const users = { ana: [...common, ...films("Ana Only", 50)], beto: [...common.slice(0, 7), ...films("Beto Only", 5)] };
http.createServer((req, res) => {
  const m = req.url.match(/^\/([a-z0-9_]+)\/(?:watchlist\/page\/(\d+)\/)?$/);
  const film = req.url.match(/^\/film\/([a-z0-9-]+)\/$/);
  if (film) {
    const all = [...users.ana, ...users.beto, ...films("Nueva", 10)];
    const f = all.find((x) => x.slug === film[1]);
    if (!f) { res.statusCode = 404; res.end("nope"); return; }
    const i = all.indexOf(f);
    const runtime = 70 + (i * 13) % 110;
    const genres = [["Comedy"], ["Drama", "Romance"], ["Horror"], ["Comedy", "Drama"], ["Science Fiction"]][i % 5];
    // similares: mezcla de pelis de la otra persona y pelis nuevas
    const sims = [users.beto[i % users.beto.length], users.ana[(i * 7) % users.ana.length], all[all.length - 1 - (i % 10)]];
    const ld = { "@type": "Movie", name: f.name, duration: `PT${Math.floor(runtime / 60)}H${runtime % 60}M`, genre: genres,
      aggregateRating: { ratingValue: 2.5 + (i % 5) * 0.4 }, director: [{ name: "Dir " + i }], image: "https://placehold.co/230x345?text=" + f.slug };
    res.end(`<meta property="og:title" content="${f.name} (${f.year})"><script type="application/ld+json">/* <![CDATA[ */${JSON.stringify(ld)}/* ]]> */</script>` +
      `<h2 class="section-heading"><a href="/film/${f.slug}/similar/">Similar Films</a></h2>` +
      sims.map((x) => `<div class="react-component" data-item-name="${x.name} (${x.year})" data-item-slug="${x.slug}"></div>`).join("") + "</section>");
    return;
  }
  if (!m || !users[m[1]]) { res.statusCode = 404; res.end("nope"); return; }
  const list = users[m[1]];
  if (!m[2]) { res.statusCode = 403; res.end("<title>Just a moment...</title>"); return; }
  const page = Number(m[2]), per = 28, items = list.slice((page - 1) * per, page * per);
  res.end(`<meta property="og:title" content="${m[1].toUpperCase()}’s Watchlist">` + items.map((f) => `<li class="griditem"><div class="react-component" data-component-class="LazyPoster" data-item-name="${f.name} (${f.year})" data-item-slug="${f.slug}"></div></li>`).join("") + (page * per < list.length ? '<a class="next" href="#">Older</a>' : ""));
}).listen(8788, () => console.log("fake letterboxd on 8788"));
