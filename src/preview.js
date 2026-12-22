// Vista previa al compartir el enlace (WhatsApp, LinkedIn, Telegram…).
const BOTS = /bot|crawl|spider|facebookexternalhit|whatsapp|telegram|slack|twitter|linkedin|discord|skype|pinterest|preview|embed/i;

export const isPreviewBot = (ua) => BOTS.test(ua || "");

/** Etiquetas que cambian según la página: la imagen siempre sale del dominio actual. */
export function previewTags(url, roomName = "") {
  const tags = { "og:image": url.origin + "/og.jpg", "og:url": url.origin + (url.pathname.startsWith("/r/") ? url.pathname : "/") };
  if (roomName) {
    tags["og:title"] = `Te invitan a «${roomName}» 🍿`;
    tags["og:description"] = "Entra, desliza y a ver en qué peli hacéis match. Gratis y sin registro.";
  }
  return tags;
}

export function withPreview(res, tags) {
  if (!(res.headers.get("content-type") || "").includes("text/html")) return res;
  return new HTMLRewriter().on("meta[property]", {
    element(el) { const v = tags[el.getAttribute("property")]; if (v) el.setAttribute("content", v); },
  }).transform(res);
}
