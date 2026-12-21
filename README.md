# WatchMatch — ¿qué vemos esta noche?

Aplicación web gratuita para que un grupo de amigos junte sus watchlists de Letterboxd,
vea qué películas tienen en común y haga *match* deslizando en el móvil. En español e inglés.

## Funcionalidades

- **Salas privadas por enlace**: crea una sala y pasa el enlace (`/r/k3x9…`, 10 caracteres imposibles de adivinar,
  fuera de los buscadores). Quien lo abre ve «Te han invitado a…» y entra con su usuario de Letterboxd en un toque.
- **Añadir personas** con su usuario, `@usuario`, enlace de perfil (`letterboxd.com/usuario`) o enlace corto `boxd.it`.
- **Watchlist compartida**: películas que están en la watchlist de todos, o de al menos N personas, con quién la tiene.
- **Votos** (★) para decidir entre las coincidencias, y filtro "Votadas".
- **🎲 Elegir al azar** entre lo que estás viendo en pantalla (las votadas tienen más probabilidad).
- **Marcar como vista** por el grupo para que deje de salir.
- **Afinidad por parejas**: cuántas películas comparte cada par de personas.
- Búsqueda, orden por coincidencias / votos / título / año, pósters y enlace a la ficha.
- **⏱ Tiempo disponible**: filtra por duración máxima ("tenemos hasta 1h 45") y mínima.
- **Filtros por género y nota media** de Letterboxd, y orden por mejor valoradas o más cortas.
- **💡 Ideas cuando no hay nada en común**:
  - *Parecidas a vuestras listas*: usa las "películas similares" de Letterboxd de lo que quiere ver cada
    persona y prioriza las que encajan con varias a la vez (o que ya están en la lista de alguien). Gratis y sin IA.
  - *✨ Pedir ideas a la IA*: Workers AI (Llama 3.3 70B, cupo gratuito diario de Cloudflare) lee una muestra
    de cada watchlist y propone películas para todos; se puede decir qué os apetece. Se comprueba que cada
    película existe en Letterboxd y cumple los filtros.
  - Las ideas se pueden **añadir a la sala** para votarlas con el resto.
- **Ficha de película** (toca el póster): director, duración, géneros, nota, quién la quiere ver y parecidas.
- **👎 Vetos**: si alguien no quiere ver una peli, desaparece de la lista (se puede deshacer).
- **👁 Vistas y notas de Letterboxd**: cada tarjeta muestra quién del grupo ya la ha visto y qué nota le dio.
  Por defecto se ocultan las que alguien ya vio. Se sincronizan solas (lista de vistas o, si Letterboxd la
  bloquea, el RSS del diario con lo último) y se pueden completar importando el **export ZIP** de Letterboxd.
- **🎁 Para ti**: lo que tus amigos puntuaron alto y tú no has visto (primero lo que ya tenías en tu watchlist),
  y **📤 para recomendar**: lo que te encantó y un amigo tiene pendiente, con un botón para mandárselo por WhatsApp.
- **🔥 Modo match**: cada persona desliza en su móvil (sí / no / vetar); cuando a todos os apetece la misma, salta el match.
- **🎯 Compatibilidad de gustos** por parejas según vuestras notas, con la peli que más os une y la que más os divide.
- **🍿 Historial** de lo que habéis visto juntos.
- **📺 Dónde verla en España**: en cada tarjeta y en la ficha, plataformas de suscripción, gratis, alquiler
  y compra (con precio). Elige vuestras plataformas (Netflix, Prime, HBO Max, Filmin, Movistar Plus+…) y
  activa "Solo en vuestras plataformas" para ver únicamente lo que podéis poner ya. Datos de JustWatch.
- **Pensada para el móvil**: barra fija con «Hacer match» y «Al azar» al alcance del pulgar, filtros y fichas en
  hojas que suben desde abajo, animaciones suaves (respetan «reducir movimiento»). Se puede instalar (PWA).
- **Español e inglés**: detecta el idioma del móvil y se puede cambiar abajo. «Dónde ver» funciona en varios países.
- **Plan B por CSV**: si una watchlist es privada o Letterboxd bloquea la lectura, se puede subir el
  `watchlist.csv` de *Settings → Data → Export your data*.

## Cómo funciona

- **Cloudflare Workers** (plan gratuito) sirve la web estática (`public/`) y una pequeña API (`src/worker.js`).
- **Cloudflare D1** (SQLite) guarda las salas: una fila por persona y otra por cada voto/veto, así que dos
  personas votando a la vez nunca se pisan. Las tablas se crean solas (`src/store.js`) y las salas sin
  cambios en 90 días se borran. Las salas antiguas de **KV** se migran solas a D1 la primera vez que se abren.
- Las fichas de película se leen de Letterboxd bajo demanda y se guardan en la caché de Cloudflare (30 días).
- Las plataformas se consultan en la API GraphQL pública de JustWatch (no oficial) cruzando por id de TMDB/IMDb
  y se cachean 12 h en Cloudflare y en el navegador.
- **Workers AI** (binding `AI`) para las ideas con IA. Si no está disponible, el resto funciona igual.
- **Aguanta picos de visitas**: el sondeo solo envía lo que ha cambiado (las listas de cada persona no se reenvían
  si no han cambiado), las lecturas de Letterboxd se cachean por usuario (10 min), las fichas y pósters se piden
  solo para lo que se ve en pantalla, y hay límites por IP para crear salas, añadir perfiles y la IA.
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
3. Te dará una URL tipo `https://watchmatch.<tu-subdominio>.workers.dev`. ¡Compártela!

### Despliegue automático desde GitHub (sin ordenador)

En Cloudflare: *Workers & Pages → Create → Import a repository*, conecta GitHub y elige este repo
con el comando de despliegue `npx wrangler deploy`. Cada push a `main` se publica solo.

Versión publicada: https://watchmatch.raulromangarces.workers.dev

## Desarrollo local

```bash
npm install
npm run dev        # http://localhost:8787 (lee Letterboxd de verdad desde tu IP)
npm test           # pruebas (parser, IA, plataformas y textos ES/EN)
```

Para probar sin conexión a Letterboxd hay un servidor falso:

```bash
node test/fake-letterboxd.mjs &      # usuarios de prueba: ana, beto
npx wrangler dev --var LETTERBOXD_BASE:http://127.0.0.1:8788
```

Workers AI en local necesita `npx wrangler login`; sin sesión, usa una copia de `wrangler.jsonc` sin el bloque `ai`.

## Límites del plan gratuito

- Workers: 100.000 peticiones/día.
- D1: 100.000 filas escritas/día (un voto ≈ 2 filas) y 5 millones leídas/día. El sondeo de cada 15 s lee 1 sola fila.
- Workers AI: cupo diario gratuito (si se agota, la app lo avisa y se puede usar "Parecidas").
- Máximo 12 personas por sala.

> Proyecto no oficial, sin relación con Letterboxd Ltd. Solo lee información pública.
