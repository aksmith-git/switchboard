// Draws the app icons (packages/web/public/icons) with no image library. The design is the chosen icon
// (an AI-generated sketch, kept out of the repo): a hub ring linked to three node rings, white on the brand
// terracotta. It is redrawn here as exact geometry measured from that image, so every size is crisp, centred and in
// the brand colour (--sb-accent #d97757). Each pixel is supersampled 4 x 4 for smooth edges, and the PNGs are written
// with node:zlib.
// Usage: node scripts/make-icons.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

const OUT = resolve(import.meta.dirname, '../packages/web/public/icons');
const BG = [0xd9, 0x77, 0x57];
const FG = [0xff, 0xff, 0xff];
// The home-screen icons (png() below) shade the terracotta from lighter at the top left to deeper at the bottom right,
// passing through BG at the centre. iOS gives web apps no dark-icon slot: in dark mode it splits a web clip's icon
// into foreground and background, and on flat two-tone art (one background colour, one glyph colour) it replaces the
// background with black. Art with a graded background fails that test, so iOS only dims it and it stays orange.
const BG_LIGHT = [0xea, 0x93, 0x73];
const BG_DEEP = [0xc2, 0x5d, 0x3f];

/** The home-screen background at (x, y) in the 1 x 1 square: a diagonal blend from BG_LIGHT through BG to BG_DEEP. */
function shade(x: number, y: number): number[] {
  const t = Math.min(Math.max((x + y) / 2, 0), 1);
  return t < 0.5
    ? BG_LIGHT.map((c, i) => c + (BG[i] - c) * (t / 0.5))
    : BG.map((c, i) => c + (BG_DEEP[i] - c) * ((t - 0.5) / 0.5));
}

// The motif in a 1 x 1 square, measured from the chosen image (1254 px) and made symmetric.
const HUB = { x: 0.5, y: 0.605, R: 0.1268, r: 0.0877 };
const TOP = { x: 0.5, y: 0.3106, R: 0.0813, r: 0.0423 };
const SIDE_DX = 0.2939;
const SIDE = { y: 0.605, R: 0.0781, r: 0.0419 };
const LINK = 0.0391;
/** The motif's bounding box centre: it sits a little above the middle, as in the chosen image. */
const MOTIF_CENTRE = { x: 0.5, y: (TOP.y - TOP.R + HUB.y + HUB.R) / 2 };

/** Is (x, y) white? scale shrinks the motif about its centre and moves it to the middle (the maskable icon). */
function glyph(x0: number, y0: number, scale = 1): boolean {
  const x = scale === 1 ? x0 : MOTIF_CENTRE.x + (x0 - 0.5) / scale;
  const y = scale === 1 ? y0 : MOTIF_CENTRE.y + (y0 - 0.5) / scale;
  const ring = (cx: number, cy: number, R: number, r: number) => {
    const d = (x - cx) ** 2 + (y - cy) ** 2;
    return d <= R * R && d >= r * r;
  };
  const inside = (cx: number, cy: number, r: number) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
  const bar = (ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax, dy = by - ay;
    const t = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy);
    if (t < 0 || t > 1) return false;
    return (x - (ax + t * dx)) ** 2 + (y - (ay + t * dy)) ** 2 <= (LINK / 2) ** 2;
  };
  const nodes = [TOP, { x: 0.5 - SIDE_DX, ...SIDE }, { x: 0.5 + SIDE_DX, ...SIDE }];
  if (ring(HUB.x, HUB.y, HUB.R, HUB.r)) return true;
  for (const n of nodes) {
    if (ring(n.x, n.y, n.R, n.r)) return true;
    // A link from the node's ring to the hub's ring, never into either hole.
    if (bar(n.x, n.y, HUB.x, HUB.y) && !inside(n.x, n.y, n.R) && !inside(HUB.x, HUB.y, HUB.R)) return true;
  }
  return false;
}

function png(size: number, scale = 1): Buffer {
  const ss = 4;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 3 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let hit = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) if (glyph((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size, scale)) hit++;
      const a = hit / (ss * ss);
      const bg = shade((px + 0.5) / size, (py + 0.5) / size);
      for (let c = 0; c < 3; c++) raw[py * (size * 3 + 1) + 1 + px * 3 + c] = Math.round(bg[c] * (1 - a) + FG[c] * a);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8);   // bit depth
  ihdr.writeUInt8(2, 9);   // RGB, opaque: iOS refuses transparent home-screen icons
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The same motif as SVG, for the browser tab: rounded corners there, since no platform masks a favicon. */
function svg(): string {
  const f = (n: number) => +(n * 64).toFixed(2);
  const ring = (cx: number, cy: number, R: number, r: number) =>
    `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f((R + r) / 2)}" stroke-width="${f(R - r)}"/>`;
  const nodes = [TOP, { x: 0.5 - SIDE_DX, ...SIDE }, { x: 0.5 + SIDE_DX, ...SIDE }];
  const link = (n: { x: number; y: number; R: number }) => {
    const dx = HUB.x - n.x, dy = HUB.y - n.y, len = Math.hypot(dx, dy);
    const ux = dx / len, uy = dy / len;
    return `<line x1="${f(n.x + ux * n.R)}" y1="${f(n.y + uy * n.R)}" x2="${f(HUB.x - ux * HUB.R)}" y2="${f(HUB.y - uy * HUB.R)}" stroke-width="${f(LINK)}"/>`;
  };
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">',
    '<rect width="64" height="64" rx="14" fill="#d97757"/>',
    '<g fill="none" stroke="#fff">',
    ring(HUB.x, HUB.y, HUB.R, HUB.r),
    ...nodes.map(n => ring(n.x, n.y, n.R, n.r)),
    ...nodes.map(link),
    '</g></svg>',
    '',
  ].join('\n');
}

/**
 * favicon.ico for browsers that ask for /favicon.ico (history, bookmarks, the address bar's suggestions): 16, 32 and
 * 48 px, each a PNG inside the ICO (supported by every browser since Windows Vista). Rounded like the SVG tab icon.
 */
function ico(sizes: number[]): Buffer {
  const images = sizes.map(s => roundedPng(s));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);  // reserved
  header.writeUInt16LE(1, 2);  // type: icon
  header.writeUInt16LE(sizes.length, 4);
  let offset = 6 + 16 * sizes.length;
  const entries = sizes.map((s, i) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(s >= 256 ? 0 : s, 0);
    e.writeUInt8(s >= 256 ? 0 : s, 1);
    e.writeUInt8(0, 2);         // no palette
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);      // colour planes
    e.writeUInt16LE(32, 6);     // bits per pixel
    e.writeUInt32LE(images[i].length, 8);
    e.writeUInt32LE(offset, 12);
    offset += images[i].length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images]);
}

/** An RGBA PNG with corners rounded like the SVG (rx 14 of 64), for the favicon only: tabs show corners as drawn. */
function roundedPng(size: number): Buffer {
  const ss = 4;
  const rx = (14 / 64) * size;
  const inRounded = (x: number, y: number) => {
    const cx = Math.min(Math.max(x, rx), size - rx), cy = Math.min(Math.max(y, rx), size - rx);
    return (x - cx) ** 2 + (y - cy) ** 2 <= rx * rx;
  };
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let hit = 0, cover = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const x = px + (sx + 0.5) / ss, y = py + (sy + 0.5) / ss;
        if (!inRounded(x, y)) continue;
        cover++;
        if (glyph(x / size, y / size)) hit++;
      }
      const o = py * (size * 4 + 1) + 1 + px * 4;
      const a = cover ? hit / cover : 0;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.round(BG[c] * (1 - a) + FG[c] * a);
      raw[o + 3] = Math.round((cover / (ss * ss)) * 255);
    }
  }
  return encodePng(size, raw, 6);
}

function encodePng(size: number, raw: Buffer, colourType: 2 | 6): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(colourType, 9);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(OUT, { recursive: true });
// Served from the site root, where browsers look for it without being told.
writeFileSync(join(OUT, '..', 'favicon.ico'), ico([16, 32, 48]));
console.log(`wrote ${join(OUT, '..', 'favicon.ico')}`);
const outputs: [string, Buffer | string][] = [
  ['favicon-32.png', roundedPng(32)],
  ['apple-touch-icon.png', png(180)],
  ['icon-192.png', png(192)],
  ['icon-512.png', png(512)],
  // The Mac: Safari's Add to Dock and Chrome or Edge installs draw the Dock icon at up to 512 pt, 1024 px on Retina,
  // and blur when they have to scale up the 180 px touch icon or the 512 px icon. index.html offers this file as a
  // 1024 px apple-touch-icon too.
  ['icon-1024.png', png(1024)],
  // Android crops a maskable icon to a circle or squircle inside the middle 80 %: the motif is shrunk to fit it.
  ['icon-512-maskable.png', png(512, 0.8)],
  ['icon.svg', svg()],
];
for (const [name, data] of outputs) {
  writeFileSync(join(OUT, name), data);
  console.log(`wrote ${join(OUT, name)}`);
}
