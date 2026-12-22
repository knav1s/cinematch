import { test } from "node:test";
import assert from "node:assert/strict";
import { isPreviewBot, previewTags } from "../src/preview.js";
import { createDemo } from "../public/demo.js";

test("la vista previa usa el dominio actual y el nombre de la sala", () => {
  const home = previewTags(new URL("https://x.dev/"));
  assert.equal(home["og:image"], "https://x.dev/og.jpg");
  assert.ok(!home["og:title"]);
  assert.match(previewTags(new URL("https://x.dev/r/abc"), "Viernes")["og:title"], /Viernes/);
});

test("reconoce a quien pide vistas previas y no a un navegador", () => {
  assert.ok(isPreviewBot("WhatsApp/2.23.20"));
  assert.ok(isPreviewBot("LinkedInBot/1.0 (compatible)"));
  assert.ok(!isPreviewBot("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1"));
});

test("en la demo, tu sí completa un match y se puede deshacer", () => {
  const demo = createDemo((n, y) => n + "|" + y, { room: "Demo", me: "Tú" });
  const film = "Jurassic Park|1993";
  const body = { film, voter: "demo-me" };
  assert.equal(demo("/rooms/demo").members.length, 3);
  assert.equal(demo("/rooms/demo/votes", { method: "POST", body }).room.votes[film].length, 3);
  const after = demo("/rooms/demo/vetoes", { method: "POST", body }).room;
  assert.equal(after.votes[film].length, 2);
  assert.deepEqual(after.vetoes[film], ["demo-me"]);
  assert.equal(demo("/rooms/demo/members", { method: "POST", body: {} }), null);
});
