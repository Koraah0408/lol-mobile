'use strict';
// Convierte public/icon.svg en un .ico (256, 64, 48, 32, 16 px) para el ejecutable.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

(async () => {
  const out = process.argv[2] || 'icon.ico';
  const svg = fs.readFileSync(path.join(__dirname, '..', 'public', 'icon.svg'));
  const sizes = [256, 64, 48, 32, 16];
  const pngs = await Promise.all(sizes.map((s) => sharp(svg, { density: 600 }).resize(s, s).png().toBuffer()));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = 6 + 16 * sizes.length;
  const entries = sizes.map((s, i) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(s >= 256 ? 0 : s, 0);
    e.writeUInt8(s >= 256 ? 0 : s, 1);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(pngs[i].length, 8);
    e.writeUInt32LE(offset, 12);
    offset += pngs[i].length;
    return e;
  });
  fs.writeFileSync(out, Buffer.concat([header, ...entries, ...pngs]));
})().catch((e) => { console.error(e); process.exit(1); });
