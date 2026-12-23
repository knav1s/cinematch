import { test } from "node:test";
import assert from "node:assert/strict";
import { starterFilms } from "../public/starter.js";

test("el mazo inicial está completo y sin repetidas", () => {
  const films = starterFilms((n, y) => `${n}|${y}`);
  assert.ok(films.length >= 30);
  assert.equal(new Set(films.map((f) => f.k)).size, films.length);
  for (const f of films) {
    assert.ok(f.s && f.n && f.y && f.es, f.n);
    assert.ok(f.meta.r > 60 && f.meta.g.length, f.n);
    assert.match(f.meta.p, /^https:\/\//, f.n);
  }
});
