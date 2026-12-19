# 🎬 CineMatch — watchlist compartida de Letterboxd

Aplicación web gratuita para que un grupo de amigos junte sus watchlists de Letterboxd
y vea qué películas tienen en común para elegir qué ver.

## Funcionalidades

- **Salas compartidas**: crea una sala y pasa el enlace (`/r/abc123`). Todos ven lo mismo; se actualiza sola cada 15 s.
- **Añadir personas** con su usuario, `@usuario`, enlace de perfil (`letterboxd.com/usuario`) o enlace corto `boxd.it`.
- **Watchlist compartida**: películas que están en la watchlist de todos, o de al menos N personas, con quién la tiene.
- **Votos** (★) para decidir entre las coincidencias, y filtro "Votadas".
- **🎲 Elegir al azar** entre lo que estás viendo en pantalla (las votadas tienen más probabilidad).
- **Marcar como vista** por el grupo para que deje de salir.
- **Afinidad por parejas**: cuántas películas comparte cada par de personas.
- Búsqueda, orden por coincidencias / votos / título / año, pósters y enlace a la ficha.
- **Plan B por CSV**: si una watchlist es privada o Letterboxd bloquea la lectura, se puede subir el
  `watchlist.csv` de *Settings → Data → Export your data*.

## Cómo funciona

- **Cloudflare Workers** (plan gratuito) sirve la web estática (`public/`) y una pequeña API (`src/worker.js`).
- **Cloudflare KV** guarda las salas (caducan a los 90 días sin cambios).
- Letterboxd no tiene API pública abierta, así que el Worker lee las páginas públicas de la watchlist
  (`letterboxd.com/<usuario>/watchlist/page/N/`), hasta 40 páginas (~1.100 películas) por persona.
- Las películas se cruzan por título normalizado + año, así que se mezclan bien perfiles leídos y CSV.

## Desplegar gratis (≈5 minutos)

1. Crea una cuenta gratuita en [Cloudflare](https://dash.cloudflare.com/sign-up).
2. En tu ordenador, con Node 20+:
   ```bash
   npm install
   npx wrangler login     # abre el navegador para autorizar
   npm run deploy         # crea el KV automáticamente y publica
   ```
3. Te dará una URL tipo `https://cinematch.<tu-subdominio>.workers.dev`. ¡Compártela!

### Despliegue automático desde GitHub (opcional)

El workflow `.github/workflows/deploy.yml` publica en cada push a `main`. Añade en
*Settings → Secrets and variables → Actions* del repo:

- `CLOUDFLARE_API_TOKEN`: crea uno en Cloudflare → *My Profile → API Tokens* con la plantilla **Edit Cloudflare Workers**.
- `CLOUDFLARE_ACCOUNT_ID`: aparece en el panel de Workers de Cloudflare.

## Desarrollo local

```bash
npm install
npm run dev        # http://localhost:8787 (lee Letterboxd de verdad desde tu IP)
npm test           # pruebas del parser
```

Para probar sin conexión a Letterboxd hay un servidor falso:

```bash
node test/fake-letterboxd.mjs &      # usuarios de prueba: ana, beto
npx wrangler dev --var LETTERBOXD_BASE:http://127.0.0.1:8788
```

## Límites del plan gratuito

100.000 peticiones/día en Workers y 1.000 escrituras/día en KV (cada alta, voto o cambio en una sala es
una escritura): de sobra para grupos de amigos. Máximo 12 personas por sala.

> Proyecto no oficial, sin relación con Letterboxd Ltd. Solo lee información pública.
