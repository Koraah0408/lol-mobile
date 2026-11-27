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
  return cached(`dd_spells_${v}_${LANG}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/summoner.json`);
    const out = {};
    for (const s of Object.values(j.data)) {
      if (!(s.modes || []).includes('CLASSIC')) continue;
      out[s.key] = { id: Number(s.key), name: s.name, img: `${CDN}/cdn/${v}/img/spell/${s.image.full}` };
    }
    return out;
  });
}

async function items() {
  const v = await version();
  return cached(`dd_items_${v}_${LANG}`, 24 * 7 * HOUR, async () => {
    const j = await fetchJson(`${CDN}/cdn/${v}/data/${LANG}/item.json`);
    const out = {};
    for (const [id, it] of Object.entries(j.data)) {
      out[id] = { name: it.name, img: `${CDN}/cdn/${v}/img/item/${id}.png` };
    }
    return out;
  });
}

module.exports = { version, champions, runes, spells, items, CDN };
