'use strict';
// Data Dragon: datos oficiales y públicos de Riot (campeones, runas, hechizos, objetos).
const { cached, fetchJson, HOUR } = require('./cache');

const CDN = 'https://ddragon.leagueoflegends.com';
const LANG = process.env.LOL_LANG || 'es_MX';

const stripHtml = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

async function version() {
  return cached('dd_version', 6 * HOUR, async () => (await fetchJson(`${CDN}/api/versions.json`))[0]);
}

async function champions() {
  const v = await version();
  return cached(`dd_champions_${v}_${LANG}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/champion.json`);
    return Object.values(j.data).map((c) => ({
      id: Number(c.key),
      alias: c.id,
      name: c.name,
      title: c.title,
      tags: c.tags,
      info: c.info,
      img: `${CDN}/cdn/${v}/img/champion/${c.image.full}`,
    })).sort((a, b) => a.name.localeCompare(b.name, 'es'));
  });
}

async function runes() {
  const v = await version();
  return cached(`dd_runes_${v}_${LANG}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/runesReforged.json`);
    return j.map((t) => ({
      id: t.id,
      name: t.name,
      icon: `${CDN}/cdn/img/${t.icon}`,
      slots: t.slots.map((s) => s.runes.map((r) => ({
        id: r.id,
        name: r.name,
        icon: `${CDN}/cdn/img/${r.icon}`,
        desc: stripHtml(r.shortDesc),
      }))),
    }));
  });
}

async function spells() {
  const v = await version();
  return cached(`dd_spells3_${v}_${LANG}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/summoner.json`);
    const out = {};
    for (const s of Object.values(j.data)) {
      const modes = (s.modes || []).filter((m) => m === 'CLASSIC' || m === 'ARAM');
      if (!modes.length) continue;
      out[s.key] = { id: Number(s.key), idName: s.id, modes, cooldown: (s.cooldown || [])[0] || 0, name: s.name, img: `${CDN}/cdn/${v}/img/spell/${s.image.full}` };
    }
    return out;
  });
}

async function items() {
  const v = await version();
  return cached(`dd_items2_${v}_${LANG}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/item.json`);
    const out = {};
    for (const [id, it] of Object.entries(j.data)) {
      out[id] = {
        name: it.name,
        img: `${CDN}/cdn/${v}/img/item/${id}.png`,
        tags: it.tags || [],
        gold: (it.gold && it.gold.total) || 0,
        // Objeto terminado en la Grieta: se compra, no se mejora a otro y no es exclusivo de Ornn.
        full: !!(it.gold && it.gold.purchasable && !(it.into && it.into.length) && it.maps && it.maps['11']
          && !it.requiredAlly && (it.gold.total || 0) >= 2200),
        desc: stripHtml(it.plaintext || ''),
      };
    }
    return out;
  });
}

/** Consejos oficiales de Riot para jugar con y contra un campeón. */
async function championTips(alias) {
  const v = await version();
  if (!/^[A-Za-z0-9]+$/.test(String(alias || ''))) return { ally: [], enemy: [] };
  return cached(`dd_tips_${v}_${LANG}_${alias}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/champion/${alias}.json`);
    const c = j.data && j.data[alias];
    return {
      ally: (c && c.allytips || []).map(stripHtml).filter(Boolean),
      enemy: (c && c.enemytips || []).map(stripHtml).filter(Boolean),
    };
  });
}

module.exports = { version, champions, runes, spells, items, championTips, CDN };
