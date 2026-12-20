// Servidor falso de Letterboxd para pruebas locales: node test/fake-letterboxd.mjs
import http from "node:http";
const films = (prefix, n) => Array.from({ length: n }, (_, i) => ({ slug: `${prefix.toLowerCase().replace(/ /g, "-")}-${i}`, name: `${prefix} ${i}`, year: 2000 + (i % 20) }));
const common = films("Common Film", 10);
const users = { ana: [...common, ...films("Ana Only", 50)], beto: [...common.slice(0, 7), ...films("Beto Only", 5)] };
http.createServer((req, res) => {
  // vistas: ana tiene /films/ (con notas); beto solo RSS (en /films/ hay reto anti-bots, como en la realidad)
  const seenOf = { ana: [...films("Beto Only", 5), ...films("Vista", 80)], beto: [...films("Ana Only", 8), ...films("Vista", 10)] };
  const fm = req.url.match(/^\/([a-z0-9_]+)\/films\/(?:page\/(\d+)\/)?$/);
  if (fm) {
    if (fm[1] !== "ana") { res.statusCode = 403; res.end("<title>Just a moment...</title>"); return; }
    const page = Number(fm[2] || 1), per = 72, list = seenOf.ana, items = list.slice((page - 1) * per, page * per);
    const last = Math.ceil(list.length / per);
    res.end(items.map((f, i) => `<li class="griditem"><div class="react-component" data-item-name="${f.name} (${f.year})" data-item-slug="${f.slug}"></div><p class="poster-viewingdata"><span class="rating -tiny rated-${(i % 10) + 1}">x</span>${i % 7 === 0 ? '<span class="like liked-micro has-icon icon-liked"></span>' : ""}</p></li>`).join("") +
      Array.from({ length: last }, (_, i) => `<a href="/ana/films/page/${i + 1}/">${i + 1}</a>`).join("") + (page < last ? '<a class="next" href="#">Older</a>' : ""));
    return;
  }
  const rm = req.url.match(/^\/([a-z0-9_]+)\/rss\/$/);
  if (rm && seenOf[rm[1]]) {
    res.setHeader("Content-Type", "application/rss+xml");
    res.end(`<rss><channel>${seenOf[rm[1]].map((f, i) => `<item><title>${f.name}</title><link>https://letterboxd.com/${rm[1]}/film/${f.slug}/</link><letterboxd:watchedDate>2026-12-0${(i % 9) + 1}</letterboxd:watchedDate><letterboxd:filmTitle>${f.name}</letterboxd:filmTitle><letterboxd:filmYear>${f.year}</letterboxd:filmYear><letterboxd:memberRating>${(i % 5) + 1}.0</letterboxd:memberRating><letterboxd:memberLike>${i % 3 ? "No" : "Yes"}</letterboxd:memberLike></item>`).join("")}</channel></rss>`);
    return;
  }
  const m = req.url.match(/^\/([a-z0-9_]+)\/(?:watchlist\/page\/(\d+)\/)?$/);
  const film = req.url.match(/^\/film\/([a-z0-9-]+)\/$/);
  if (film) {
    const all = [...users.ana, ...users.beto, ...films("Nueva", 10), ...films("Vista", 80)];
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
