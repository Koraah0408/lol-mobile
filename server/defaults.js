'use strict';
// Dónde encontrar el servidor de enlace.
//  1. Variable LOLM_RELAY o "relayUrl" en config.json (para pruebas o servidores propios).
//  2. DISCOVERY_URL: archivo relay.json del repositorio; así se puede cambiar de hosting
//     sin volver a compilar el programa ni la app.
//  3. RELAY_URL: respaldo grabado al compilar.
module.exports = {
  DISCOVERY_URL: 'https://raw.githubusercontent.com/Koraah0408/lol-mobile/main/relay.json',
  RELAY_URL: '',
};
