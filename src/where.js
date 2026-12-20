// Dónde ver una película (por defecto en España) con los datos de JustWatch,
// la misma fuente que usan Letterboxd y TMDB para su "Where to watch".

const JW = "https://apis.justwatch.com/graphql";
const IMG = "https://images.justwatch.com";

const QUERY = `query Search($country: Country!, $language: Language!, $first: Int!, $filter: TitleFilter) {
  popularTitles(country: $country, first: $first, filter: $filter) {
    edges { node {
      id objectType
      content(country: $country, language: $language) {
        title originalTitle originalReleaseYear fullPath
        externalIds { imdbId tmdbId }
      }
      offers(country: $country, platform: WEB) {
        monetizationType presentationType standardWebURL
        retailPrice(language: $language)
        package { packageId clearName technicalName icon(profile: S100) }
      }
    } }
  }
}`;

// Orden y nombre de cada tipo de oferta
export const KINDS = {
  FLATRATE: "Suscripción",
  FREE: "Gratis",
  ADS: "Gratis con anuncios",
  RENT: "Alquiler",
  BUY: "Compra",
};

/** Elige el resultado correcto: primero por ids (TMDB/IMDb), si no por título y año. */
export function pickTitle(edges, { tmdb, imdb, title, year }) {
  const nodes = edges.map((e) => e.node).filter((n) => n && n.objectType === "MOVIE" && n.content);
  const norm = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  return (
    nodes.find((n) => tmdb && Number(n.content.externalIds?.tmdbId) === Number(tmdb)) ||
    nodes.find((n) => imdb && n.content.externalIds?.imdbId === imdb) ||
    nodes.find((n) => [n.content.title, n.content.originalTitle].some((t) => norm(t) === norm(title)) &&
      (!year || Math.abs((n.content.originalReleaseYear || 0) - year) <= 1)) ||
    null
  );
}

/** Ofertas agrupadas por tipo, una por plataforma (la de mejor calidad/precio). */
export function groupOffers(node) {
  const groups = {};
  const seen = new Set();
  const offers = (node?.offers || []).slice().sort((a, b) => (a.presentationType === "_4K" ? -1 : 0) - (b.presentationType === "_4K" ? -1 : 0));
  for (const o of offers) {
    if (!KINDS[o.monetizationType] || !o.package) continue;
    // "Netflix Standard with Ads" o "Prime Video with Ads" son la misma plataforma
    const base = o.package.clearName.replace(/\s+(Standard\s+)?with Ads$/i, "").trim();
    const id = `${o.monetizationType}:${base}`;
    if (seen.has(id)) continue;
    seen.add(id);
    (groups[o.monetizationType] ||= []).push({
      id: o.package.packageId,
      name: base,
      tech: o.package.technicalName,
      icon: o.package.icon ? IMG + o.package.icon.replace("{profile}", "s100").replace(/\{format\}/, "webp") : null,
      url: o.standardWebURL || null,
      price: o.retailPrice || null,
    });
  }
  // "HBO Max Amazon Channel" sobra si ya está "HBO Max"
  for (const list of Object.values(groups)) {
    const names = new Set(list.map((o) => o.name.toLowerCase()));
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i].name.match(/^(.*?)\s+Amazon Channel$/i);
      if (m && names.has(m[1].toLowerCase())) list.splice(i, 1);
    }
  }
  return groups;
}

/** Consulta JustWatch. Devuelve { found, url, offers: { FLATRATE: [...], ... } }. */
export async function fetchWhere({ title, year, tmdb, imdb }, country = "ES", language = "es") {
  const res = await fetch(JW, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 CineMatch" },
    body: JSON.stringify({
      query: QUERY,
      variables: { country, language, first: 8, filter: { searchQuery: title, objectTypes: ["MOVIE"] } },
    }),
  });
  if (!res.ok) throw new Error(`JustWatch HTTP ${res.status}`);
  const data = await res.json();
  if (data.errors?.length) throw new Error("JustWatch: " + data.errors[0].message);
  const node = pickTitle(data.data?.popularTitles?.edges || [], { tmdb, imdb, title, year });
  if (!node) return { found: false, offers: {} };
  return {
    found: true,
    url: node.content.fullPath ? "https://www.justwatch.com" + node.content.fullPath : null,
    offers: groupOffers(node),
  };
}
