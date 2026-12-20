import { test } from "node:test";
import assert from "node:assert/strict";
import { pickTitle, groupOffers } from "../src/where.js";

const node = (title, year, tmdbId, extra = {}) => ({ node: { objectType: "MOVIE", content: { title, originalTitle: extra.original || title, originalReleaseYear: year, externalIds: { tmdbId: String(tmdbId) } }, offers: extra.offers || [] } });

test("pickTitle prioriza el id de TMDB y luego título original + año", () => {
  const edges = [node("El vecindario", 2019, 611605), node("El apartamento", 1960, 284, { original: "The Apartment" })];
  assert.equal(pickTitle(edges, { tmdb: 284, title: "The Apartment", year: 1960 }).content.title, "El apartamento");
  assert.equal(pickTitle(edges, { title: "The Apartment", year: 1960 }).content.title, "El apartamento");
  assert.equal(pickTitle(edges, { title: "The Apartment", year: 1990 }), null);
});

test("groupOffers agrupa, quita duplicados 'with Ads' y canales de Amazon redundantes", () => {
  const pkg = (id, clearName) => ({ packageId: id, clearName, technicalName: "x", icon: `/icon/${id}/{profile}/x.{format}` });
  const g = groupOffers({ offers: [
    { monetizationType: "FLATRATE", package: pkg(8, "Netflix") },
    { monetizationType: "FLATRATE", package: pkg(1796, "Netflix Standard with Ads") },
    { monetizationType: "FLATRATE", package: pkg(1899, "HBO Max") },
    { monetizationType: "FLATRATE", package: pkg(1825, "HBO Max Amazon Channel") },
    { monetizationType: "FLATRATE", package: pkg(201, "MUBI Amazon Channel") },
    { monetizationType: "RENT", retailPrice: "2,99€", package: pkg(35, "Rakuten TV") },
    { monetizationType: "CINEMA", package: pkg(1, "Cines") },
  ] });
  assert.deepEqual(g.FLATRATE.map((o) => o.name), ["Netflix", "HBO Max", "MUBI Amazon Channel"]);
  assert.equal(g.RENT[0].price, "2,99€");
  assert.equal(g.FLATRATE[0].icon, "https://images.justwatch.com/icon/8/s100/x.webp");
  assert.equal(g.CINEMA, undefined);
});
