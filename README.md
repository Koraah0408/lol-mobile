# LoL Mobile

Controla el cliente de League of Legends desde el celular, desde cualquier red:

- **Aceptar partida** con alarma en el celular, o de forma automática.
- **Buscar / cancelar cola** y **cambiar tus roles**.
- **Draft en vivo**: ver ambos equipos, banear, mostrar y fijar campeón, pedir cambio de rol/turno/campeón.
- **Picks recomendados** según tu rol, el rival de línea, la sinergia con tus aliados y el balance AD/AP, y **picks malos** para ese draft.
- **Todos los campeones** con runas, hechizos, objetos y habilidades por rol, con datos de **Maestro+ (top jugadores)**, Esmeralda+, etc.
- **Poner runas en el cliente** con un toque o automáticamente al fijar campeón.
- **Tus páginas de runas**: hasta 6 por campeón (p. ej. contra AD y contra AP), copiar páginas del cliente,
  editor con la descripción de cada runa; la marcada «Al fijar» se pone sola.
- **Hechizos de invocador**: elige D y F, intercámbialos, guárdalos por campeón y elige si Destello va en D o F.
- **Pick y ban automáticos**: el mejor campeón para el draft (de los que tienes o de tu champion pool
  por rol) se muestra al empezar y se fija a los N segundos; banea de tu lista o al más fuerte de tu línea.
- **Rangos y winrates** de tu equipo en la selección y de los 10 jugadores en partida.
- **Plan de partida**: consejos escritos contra cada rival, línea favorable o difícil, y build de
  Maestro+ con ajustes contra ese equipo (antiheal, armadura, resistencia mágica, penetración).
- **Avisos con el celular bloqueado** (APK): notificación con sonido y botón «Aceptar».
- **Premades y rachas**: quién va en dúo, rachas de victorias/derrotas, maestría y one-tricks.
- **Partida en vivo en el celular**: marcador, oro por equipo, timers de dragón, larvas, heraldo, barón
  e inhibidores, siguiente objeto y rastreador de Destello/hechizos rivales.
- **Análisis de partidas**: nota por área (CS, visión, participación, daño, muertes) contra tu rol y tu
  rival de línea, tendencias y consejos de qué mejorar.
- **ARAM**: build y runas de ARAM, mejor opción entre tu campeón y la banca, y volver a tirar.
  Arena se activa sola cuando u.gg tenga datos del modo.
- **Enfrentamientos** e **historial** de partidas.

## Cómo se usa

1. En la laptop descarga y abre **LoL-Mobile-PC.exe** (de la página del proyecto o de *Releases*).
   Se abre un panel con un **código de 6 caracteres**.
2. En el celular instala **LoL-Mobile.apk** (o usa la versión web desde la página) y escribe el código.
3. Listo. Funciona con datos móviles o cualquier WiFi; la PC solo necesita internet.

Windows puede mostrar "Windows protegió su PC" porque el `.exe` no está firmado: *Más información → Ejecutar de todas formas*.
Android pedirá permitir "instalar apps desconocidas" para instalar el APK.

## Cómo funciona

```
Celular (APK o web) ──► Servidor de enlace (relay) ◄── LoL-Mobile-PC.exe ──► Cliente de LoL (API local LCU)
                                                              │
                                                              └──► u.gg + Data Dragon (estadísticas)
```

- El **programa de PC** habla con el cliente de LoL (que solo acepta conexiones locales) y abre una
  conexión **saliente** al relay: no hay que abrir puertos.
- El **relay** solo reenvía mensajes. No guarda tokens ni datos: la PC valida cada petición con el token
  que le dio al celular al vincularlo. Los códigos duran 10 minutos y sirven una sola vez.
- El panel de la PC (`http://localhost:3737/pc.html`) muestra el código, el estado y los celulares
  vinculados (se pueden quitar).
- También funciona sin internet, en la misma red WiFi (sección "Usar solo en la red local" del panel).

La dirección del relay se lee de [`relay.json`](relay.json). Así se puede cambiar de hosting sin
publicar otra versión del programa ni de la app.

## Desarrollo

```bash
npm install
npm start            # programa de PC con el cliente real
npm run mock         # cliente de LoL simulado (cola, ready check, draft…)
```

Variables útiles: `PORT` (3737), `LOLM_RELAY` (relay propio, p. ej. `http://localhost:8787`),
`LOL_PATH` (carpeta de LoL), `LOLM_NO_OPEN=1` (no abrir el navegador).

### Relay en local

```bash
cd relay && npm install && node server.js      # puerto 8787
node scripts/build-relay-site.js               # página de descarga + app web en relay/public
```

### Publicar el relay en Render (gratis)

1. En [render.com](https://render.com) → **New → Blueprint** → elige este repositorio (usa `render.yaml`).
2. Copia la dirección que te da (p. ej. `https://lol-mobile-relay.onrender.com`) en `relay.json` y súbelo.

El plan gratis se duerme tras 15 minutos sin uso. Para evitarlo el relay se hace "ping" a sí mismo cada
10 minutos (usa `RENDER_EXTERNAL_URL`) y el programa de PC también lo hace mientras está abierto.

### Compilar el programa de PC (.exe)

```bash
node scripts/build-exe.js
```

Genera `dist/LoL-Mobile-PC.exe` (Node SEA: incluye Node, no hace falta instalarlo).

### Compilar la app de Android (.apk)

```bash
npx cap sync android
cd android && gradlew assembleDebug
```

Queda en `android/app/build/outputs/apk/debug/app-debug.apk`. Necesita Java 21+ (`JAVA_HOME`) y el
Android SDK (`android/local.properties` con `sdk.dir=…`).

## Archivos

| Ruta | Contenido |
|---|---|
| `server/lcu.js` | Conexión al cliente de LoL (lockfile, HTTPS y WebSocket de eventos). |
| `server/client.js` | Acciones: aceptar, cola, roles, draft, runas, historial. |
| `server/ugg.js` | Estadísticas de u.gg: tier list, builds, enfrentamientos, sinergias. |
| `server/recommend.js` | Motor de recomendación de picks. |
| `server/relay-client.js` | Túnel saliente al relay. |
| `server/index.js` | API, WebSocket, panel de la PC y vinculación. |
| `server/mock.js` | Cliente de LoL simulado. |
| `relay/server.js` | Servidor de enlace. |
| `public/` | App del celular (la misma en web y APK) y panel de la PC. |
| `android/` | Proyecto Android (Capacitor). |

## Notas

- LoL Mobile no está afiliado ni respaldado por Riot Games. Solo automatiza acciones del cliente
  (aceptar, runas, selección) que también se pueden hacer a mano; no modifica el juego.
- u.gg no tiene API oficial: se leen los mismos archivos que usa su web. Si cambian el formato, el ajuste
  va en `server/ugg.js`. Los datos se guardan en caché 6 horas.
- Las páginas de runas: la app usa su propia página (`LoL Mobile: …`) y, si no hay espacio, pregunta
  cuál reemplazar.
