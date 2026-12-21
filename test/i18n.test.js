import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
Object.defineProperty(globalThis, "navigator", { value: { language: "es-ES" }, configurable: true });
const { DICTIONARIES } = await import("../public/i18n.js");

test("todas las claves usadas existen en español e inglés", () => {
  const src = readFileSync("public/app.js", "utf8") + readFileSync("public/index.html", "utf8");
  const keys = new Set();
  for (const m of src.matchAll(/\bt\(\s*"([\w.]+)"/g)) keys.add(m[1]);
  for (const m of src.matchAll(/data-i18n(?:-ph|-title|-html)?="([\w.]+)"/g)) keys.add(m[1]);
  // claves elegidas con un ternario: t(cond ? "a" : "b")
  for (const m of src.matchAll(/t\([^()]*?\?\s*"([\w.]+)"\s*:\s*"([\w.]+)"/g)) { keys.add(m[1]); keys.add(m[2]); }
  assert.ok(keys.size > 150, `solo ${keys.size} claves`);
  for (const lang of ["es", "en"]) {
    const missing = [...keys].filter((k) => !(k in DICTIONARIES[lang]));
    assert.deepEqual(missing, [], `faltan en ${lang}`);
  }
  assert.deepEqual(Object.keys(DICTIONARIES.es).sort(), Object.keys(DICTIONARIES.en).sort());
});
