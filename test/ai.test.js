import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, parseAiResponse, aiRecommend } from "../src/ai.js";

const room = {
  members: [
    { name: "Ana", films: [{ k: "alien|1979", n: "Alien", y: 1979 }], seen: [{ k: "heat|1995", n: "Heat", y: 1995, r: 5 }] },
    { name: "Beto", films: [{ k: "amelie|2001", n: "Amélie", y: 2001 }] },
  ],
  watched: ["alien|1979"],
};

test("buildPrompt incluye listas, restricciones y vistas", () => {
  const msgs = buildPrompt(room, { mood: "algo de risa", minRuntime: 0, maxRuntime: 100, exclude: [] });
  const txt = msgs[1].content;
  assert.match(txt, /Ana: Alien \(1979\)/);
  assert.match(txt, /Beto: Amélie \(2001\)/);
  assert.match(txt, /duración máxima: 100 minutos/);
  assert.match(txt, /algo de risa/);
  assert.match(txt, /No recomiendes estas.*Alien \(1979\)/);
  assert.match(txt, /les encantaron:\n- Ana: Heat \(1995\)/);
});

test("parseAiResponse acepta objeto, texto con JSON y basura", () => {
  assert.deepEqual(parseAiResponse({ response: { recs: [{ title: "Up", year: 2009, reason: "x" }] } }), [{ title: "Up", year: 2009, reason: "x" }]);
  assert.equal(parseAiResponse({ response: 'Claro: {"recs":[{"title":"Up","year":"2009","reason":"y"}]} ¡Disfrutad!' })[0].year, 2009);
  assert.deepEqual(parseAiResponse({ response: "no sé" }), []);
  assert.deepEqual(parseAiResponse({ response: [{ title: "", year: 1 }] }), []);
});

test("aiRecommend cae al modelo de respaldo si el primero falla", async () => {
  const calls = [];
  const ai = { run: async (model, input) => {
    calls.push(model);
    if (model.includes("70b")) throw new Error("boom");
    return { response: { recs: [{ title: "Paddington 2", year: 2017, reason: "gusta a todos" }] } };
  } };
  const recs = await aiRecommend(ai, room, { mood: "", minRuntime: 0, maxRuntime: 0, exclude: [] });
  assert.equal(recs[0].title, "Paddington 2");
  assert.ok(calls.some((m) => m.includes("8b")));
});
