// Servidor de enlace que usa la app para vincularse con un código.
// Si está vacío se busca en relay.json del repositorio (así se puede cambiar de
// hosting sin publicar otra versión de la app).
window.LOLM_RELAY_URL = window.LOLM_RELAY_URL || '';
window.LOLM_DISCOVERY_URL = 'https://raw.githubusercontent.com/Koraah0408/lol-mobile/main/relay.json';
