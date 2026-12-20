import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLastPage, parseUsername, parseWatchlistPage, parseWatchlistCsv, filmKey, parseProfile, parsePosterFromFilmPage } from "../src/letterboxd.js";

test("parseUsername acepta usuario, @usuario y URLs", () => {
  assert.equal(parseUsername("Dave"), "dave");
  assert.equal(parseUsername("@dave_x"), "dave_x");
  assert.equal(parseUsername("https://letterboxd.com/dave/"), "dave");
  assert.equal(parseUsername("letterboxd.com/dave/watchlist/"), "dave");
  assert.equal(parseUsername("https://www.letterboxd.com/dave/films/"), "dave");
  assert.equal(parseUsername("https://letterboxd.com/film/dune/"), null);
  assert.equal(parseUsername("https://google.com/dave"), null);
  assert.equal(parseUsername(""), null);
});

test("parseWatchlistPage: marcado antiguo (data-film-slug + img alt)", () => {
  const html = `<ul class="poster-list">
    <li class="poster-container"><div class="really-lazy-load poster film-poster film-poster-1 linked-film-poster" data-film-id="1" data-film-slug="the-godfather" data-target-link="/film/the-godfather/"><img src="x" class="image" width="125" alt="The Godfather" /></div></li>
    <li class="poster-container"><div class="poster film-poster" data-film-id="2" data-film-slug="amelie" data-film-release-year="2001"><img alt="Am&eacute;lie &amp; Co" /></div></li>
  </ul>`;
  const films = parseWatchlistPage(html);
  assert.deepEqual(films[0], { slug: "the-godfather", name: "The Godfather", year: null });
  assert.equal(films[1].slug, "amelie");
  assert.equal(films[1].year, 2001);
});

test("parseWatchlistPage: marcado nuevo (LazyPoster, data-item-*)", () => {
  const html = `<li class="griditem"><div class="react-component" data-component-class="LazyPoster" data-item-name="Perfect Days (2023)" data-item-slug="perfect-days-2023" data-item-link="/film/perfect-days-2023/" data-film-id="9"></div></li>
  <li class="griditem"><div class="react-component" data-item-full-display-name="Tom &amp; Jerry (2021)" data-item-name="Tom &amp; Jerry" data-item-slug="tom-jerry-2021"></div></li>
  <li><div data-item-slug="perfect-days-2023" data-item-name="Perfect Days (2023)"></div></li>`;
  const films = parseWatchlistPage(html);
  assert.equal(films.length, 2);
  assert.deepEqual(films[0], { slug: "perfect-days-2023", name: "Perfect Days", year: 2023 });
  assert.deepEqual(films[1], { slug: "tom-jerry-2021", name: "Tom & Jerry", year: 2021 });
});

test("parseWatchlistCsv lee el export de Letterboxd", () => {
  const csv = '\uFEFFDate,Name,Year,Letterboxd URI\r\n2024-01-01,"Crouching Tiger, Hidden Dragon",2000,https://boxd.it/abc\r\n2024-01-02,Amélie,2001,https://boxd.it/def\r\n';
  const films = parseWatchlistCsv(csv);
  assert.equal(films.length, 2);
  assert.equal(films[0].name, "Crouching Tiger, Hidden Dragon");
  assert.equal(films[0].year, 2000);
  assert.equal(filmKey(films[1].name, films[1].year), "amelie|2001");
});

test("filmKey coincide entre fuentes", () => {
  assert.equal(filmKey("Amélie", 2001), filmKey("Amelie", 2001));
  assert.equal(filmKey("Tom & Jerry", 2021), "tom-and-jerry|2021");
});

test("parseProfile y póster", () => {
  const p = parseProfile(`<meta property="og:title" content="Dave’s profile" /><div class="profile-avatar"><span class="avatar"><img src="https://a.ltrbxd.com/av.jpg" /></span></div>`);
  assert.deepEqual(p, { displayName: "Dave", avatar: "https://a.ltrbxd.com/av.jpg" });
  const w = parseProfile(`<meta property="og:title" content="Dave Vis’s Watchlist"><a class="avatar -a24" href="/dave/" > <img src="https://g.com/a?rating=PG&amp;size=48" alt="Dave Vis" /></a>`);
  assert.deepEqual(w, { displayName: "Dave Vis", avatar: "https://g.com/a?rating=PG&size=96" });
  assert.equal(parsePosterFromFilmPage(`<script type="application/ld+json">{"image":"https:\\/\\/a.ltrbxd.com\\/p.jpg"}</script>`), "https://a.ltrbxd.com/p.jpg");
});

test("parseLastPage lee el paginador", () => {
  const html = `<li class="paginate-page"><a href="/dave/watchlist/page/2/">2</a></li><li class="paginate-page"><a href="/dave/watchlist/page/22/">22</a></li>`;
  assert.equal(parseLastPage(html, "dave"), 22);
  assert.equal(parseLastPage("<p>sin paginador</p>", "dave"), 1);
});

test("la última página real no cuenta como 'siguiente'", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/letterboxd.js", import.meta.url), "utf8");
  const re = new RegExp(src.match(/const hasNext = \(html\) => \/(.+)\/\.test/)[1]);
  assert.equal(re.test('<div class="paginate-nextprev paginate-disabled"><span class="next">Older</span></div>'), false);
  assert.equal(re.test('<div class="paginate-nextprev"><a class="next" href="/dave/watchlist/page/2/">Older</a></div>'), true);
});

test("parseFilmMeta lee una ficha real de Letterboxd", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseFilmMeta } = await import("../src/letterboxd.js");
  const html = readFileSync(new URL("./fixtures/film-parasite.html", import.meta.url), "utf8");
  const m = parseFilmMeta(html, "parasite-2019");
  assert.equal(m.n, "Parasite");
  assert.equal(m.y, 2019);
  assert.equal(m.r, 133);
  assert.deepEqual(m.g, ["Thriller", "Comedy", "Drama"]);
  assert.equal(m.rt, 4.51);
  assert.deepEqual(m.d, ["Bong Joon Ho"]);
  assert.equal(m.t, 496243);
  assert.equal(m.i, "tt6751668");
  assert.match(m.p, /^https:\/\/a\.ltrbxd\.com\//);
  assert.equal(m.sim.length, 6);
  assert.deepEqual(m.sim[0], { s: "no-other-choice-2025", n: "No Other Choice", y: 2025 });
});

test("parseRss lee el diario real (nota, me gusta, fecha)", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseRss } = await import("../src/letterboxd.js");
  const items = parseRss(readFileSync(new URL("./fixtures/rss.xml", import.meta.url), "utf8"));
  assert.ok(items.length >= 1);
  assert.deepEqual(items[0], { slug: "deadpool-wolverine", name: "Deadpool & Wolverine", year: 2024, rating: 3.5, liked: true, date: "2026-12-19" });
});

test("parseFilmsPage lee notas (rated-N) y me gusta", async () => {
  const { parseFilmsPage } = await import("../src/letterboxd.js");
  const html = `<ul class="grid">
    <li class="griditem"><div class="react-component" data-item-name="Alien (1979)" data-item-slug="alien"></div>
      <p class="poster-viewingdata"><span class="rating -tiny -darker rated-9"> ★★★★½ </span> <span class="like liked-micro has-icon icon-liked icon-16"></span></p></li>
    <li class="griditem"><div class="react-component" data-item-name="Cats (2019)" data-item-slug="cats-2019"></div><p class="poster-viewingdata"></p></li>
  </ul>`;
  assert.deepEqual(parseFilmsPage(html), [
    { slug: "alien", name: "Alien", year: 1979, rating: 4.5, liked: true },
    { slug: "cats-2019", name: "Cats", year: 2019, rating: null, liked: false },
  ]);
});

test("parseSeenCsv une watched.csv y ratings.csv", async () => {
  const { parseSeenCsv } = await import("../src/letterboxd.js");
  const watched = "Date,Name,Year,Letterboxd URI\n2024-01-01,Alien,1979,https://boxd.it/a\n2024-02-01,Cats,2019,https://boxd.it/b\n";
  const ratings = "Date,Name,Year,Letterboxd URI,Rating\n2024-01-02,Alien,1979,https://boxd.it/a,4.5\n";
  const seen = parseSeenCsv(watched, ratings);
  assert.equal(seen.length, 2);
  assert.equal(seen.find((f) => f.name === "Alien").rating, 4.5);
  assert.equal(seen.find((f) => f.name === "Cats").rating, null);
});
