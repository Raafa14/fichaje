# GastroTime (fichaje)

App vanilla JS de fichaje para restaurantes. Sin build ni dependencias nuevas. Firebase/Firestore (compat v10 por CDN) con respaldo en localStorage.
Archivos: `index.html`, `styles.css`, `firebase-config.js`, `js/*.js`.
Orden de scripts (importa, todo es global): utils, state, db, auth, terminal, admin, zones, print, main, audit, dashboard, secure-login.
`audit.js` envuelve las funciones de borrado de db.js para registrarlas (no cambia su lógica); `dashboard.js` es el panel con acceso por Firebase Auth (usuario `raafa14` = `raafa14@gastrotime.app`, en una instancia de Firebase aparte). `secure-login.js`: los restaurantes de `SECURE_RESTAURANTS` (ahora `emigrante`) entran con Firebase Auth (`emigrante@gastrotime.app`); el resto, como siempre.

## No romper
- Lógica de datos/cálculo intocable: db.js, auth.js, print.js, zones.js, state.js, utils.js. Solo render/HTML en terminal.js y admin.js.
- No renombrar ni borrar IDs ni funciones globales (hay ~58 `onclick` inline). Se puede AÑADIR clases, atributos y elementos.
- No cambiar claves de localStorage ni la forma de los datos en Firestore.
- `#nav-zones` y el cuadrante de zonas están desactivados a propósito (`display:none !important`): dejar así.

## Diseño (tokens en `:root` de styles.css)
- Neutros slate; acento ámbar de marca; verde = en turno/entrada; coral/rojo = salida y destructivo (solo eso).
- Radios 8/12/16. Sombras suaves de una capa. Escala tipográfica 12/14/16/20/28/48. Fuente de sistema.

## Movimiento
- 150–250ms (`--dur-fast` 150, `--dur` 200), `--ease-out`. Salida más corta que entrada.
- Pulsar = `scale(.97)`. Animar solo `transform` y `opacity`. Sin librerías (CSS o WAAPI).
- Respetar `prefers-reduced-motion` en todo.

## UI
- Objetivos táctiles >= 44px. `font-variant-numeric: tabular-nums` en horas, reloj, contadores y tablas.
- Contraste AA. `:focus-visible` siempre visible. Evitar `!important` y estilos inline nuevos.
- Móvil: bottom nav con `env(safe-area-inset-bottom)` y padding inferior en el contenido; tablas como tarjetas (`data-label`).

## QA
- Servir: `python3 -m http.server 8080` y abrir http://localhost:8080/
- Con Playwright bloquear siempre `context.route(/gstatic|firestore|googleapis|firebase/, r => r.abort())` para no tocar datos reales.
- Revisar 390, 768 y 1440 px, y `for f in js/*.js; do node --check $f; done`.
