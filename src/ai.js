// Recomendaciones con Workers AI (cupo gratuito diario de Cloudflare).

export const AI_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const FALLBACK_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";
const PER_MEMBER = 35;

function sample(arr, n) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}

const fmtFilm = (f) => (f.y ? `${f.n} (${f.y})` : f.n);

export function buildPrompt(room, { mood, minRuntime, maxRuntime, exclude, lang = "es" }) {
  const lists = room.members
    .filter((m) => m.films.length)
    .map((m) => `- ${m.name}: ${sample(m.films, PER_MEMBER).map(fmtFilm).join("; ")}`)
    .join("\n");
  // sus favoritas (nota alta o "me gusta") dicen mucho más de su gusto que la watchlist
  const favs = room.members
    .map((m) => ({ m, f: (m.seen || []).filter((f) => (f.r && f.r >= 4.5) || f.l) }))
    .filter((x) => x.f.length)
    .map(({ m, f }) => `- ${m.name}: ${sample(f, 20).map(fmtFilm).join("; ")}`)
    .join("\n");
  const seenAll = room.members.flatMap((m) => m.seen || []);
  const watched = new Set(room.watched || []);
  const seen = [
    ...room.members.flatMap((m) => m.films).filter((f) => watched.has(f.k)).map(fmtFilm),
    ...sample(seenAll, 40).map(fmtFilm),
  ];
  const rules = [];
  if (minRuntime) rules.push(`duración mínima: ${minRuntime} minutos`);
  if (maxRuntime) rules.push(`duración máxima: ${maxRuntime} minutos (es estricto: tienen ese tiempo)`);
  if (mood) rules.push(`lo que les apetece hoy: "${mood}"`);
  const avoid = [...new Set([...seen, ...exclude])].slice(0, 80);
  return [
    {
      role: "system",
      content:
        "Eres un experto en cine que recomienda películas a grupos de amigos. " +
        "Respondes SOLO con JSON válido, sin texto adicional. Solo recomiendas películas reales que existen, " +
        "con su título original tal y como aparece en Letterboxd o IMDb y el año de estreno correcto.",
    },
    {
      role: "user",
      content:
        `Un grupo quiere ver una película juntos, pero apenas tienen películas en común en sus watchlists.\n` +
        `Estas son muestras de lo que cada persona quiere ver:\n${lists}\n\n` +
        (favs ? `Y estas son películas que ya vieron y les encantaron:\n${favs}\n\n` : "") +
        `Recomienda 8 películas que puedan gustar a TODOS a la vez, buscando el punto en común entre sus gustos ` +
        `(géneros, directores, épocas, tono). Pueden ser películas de alguna de las listas si encajan con el resto, ` +
        `o películas nuevas.\n` +
        (rules.length ? `Restricciones: ${rules.join("; ")}.\n` : "") +
        (avoid.length ? `No recomiendes estas, ya las han visto o descartado: ${avoid.join("; ")}.\n` : "") +
        `Devuelve un objeto JSON con la forma {"recs":[{"title":"...","year":1999,"reason":"..."}]}. ` +
        `"reason" es una frase corta en ${lang === "en" ? "INGLÉS (English)" : "español"} que explica por qué encaja con cada persona, mencionando sus nombres.`,
    },
  ];
}

const SCHEMA = {
  type: "json_schema",
  json_schema: {
    type: "object",
    properties: {
      recs: {
        type: "array",
        items: {
          type: "object",
          properties: { title: { type: "string" }, year: { type: "integer" }, reason: { type: "string" } },
          required: ["title", "year", "reason"],
        },
      },
    },
    required: ["recs"],
  },
};

export function parseAiResponse(out) {
  let data = out && out.response !== undefined ? out.response : out;
  if (typeof data === "string") {
    const m = data.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    if (!m) return [];
    try { data = JSON.parse(m[0]); } catch { return []; }
  }
  const list = Array.isArray(data) ? data : data && Array.isArray(data.recs) ? data.recs : [];
  return list
    .filter((r) => r && typeof r.title === "string" && r.title.trim())
    .map((r) => ({
      title: r.title.trim().slice(0, 150),
      year: Number.isInteger(Number(r.year)) && Number(r.year) > 1880 ? Number(r.year) : null,
      reason: String(r.reason || "").slice(0, 400),
    }))
    .slice(0, 10);
}

export async function aiRecommend(ai, room, opts) {
  if (!room.members.some((m) => m.films.length)) return [];
  const messages = buildPrompt(room, opts);
  for (const model of [AI_MODEL, FALLBACK_MODEL]) {
    try {
      let out;
      try {
        out = await ai.run(model, { messages, max_tokens: 1200, temperature: 0.8, response_format: SCHEMA });
      } catch {
        out = await ai.run(model, { messages, max_tokens: 1200, temperature: 0.8 });
      }
      const recs = parseAiResponse(out);
      if (recs.length) return recs;
    } catch (e) {
      console.error("AI error", model, e && e.message);
    }
  }
  throw new Error("La IA no ha devuelto recomendaciones. Puede que se haya agotado el cupo gratuito de hoy; prueba con «Parecidas».");
}
