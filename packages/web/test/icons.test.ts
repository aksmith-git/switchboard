/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import indexHtml from '../index.html?raw';
import manifestText from '../public/manifest.webmanifest?raw';

// The app icons come from scripts/make-icons.ts. iOS refuses a transparent home-screen icon, and Android crops a
// maskable one, so each file is checked for its size and colour type, and the maskable icon must be its own file.

const icon = (src: string) => readFileSync(new URL(`../public${src}`, import.meta.url));
/** Width, height and PNG colour type (2 = RGB, no alpha) from the IHDR chunk. */
const pngInfo = (b: Buffer) => ({ width: b.readUInt32BE(16), height: b.readUInt32BE(20), colourType: b.readUInt8(25) });

describe('the app icons', () => {
  const manifest = JSON.parse(manifestText) as { icons: { src: string; sizes: string; purpose?: string }[] };

  it('are opaque PNGs at the sizes the manifest says', () => {
    for (const i of manifest.icons) {
      const [w, h] = i.sizes.split('x').map(Number);
      expect(pngInfo(icon(i.src.replace(/\?.*$/, ''))), i.src).toEqual({ width: w, height: h, colourType: 2 });
    }
  });

  it('give Android a maskable icon of its own, with the motif inside the safe area', () => {
    const maskable = manifest.icons.filter(i => i.purpose === 'maskable');
    expect(maskable).toHaveLength(1);
    expect(manifest.icons.filter(i => i.purpose !== 'maskable').map(i => i.src)).not.toContain(maskable[0].src);
  });

  it('include /favicon.ico with 16, 32 and 48 px images, for browsers that ask for it without a link', () => {
    const b = icon('/favicon.ico');
    expect([b.readUInt16LE(0), b.readUInt16LE(2), b.readUInt16LE(4)]).toEqual([0, 1, 3]);
    const sizes = [0, 1, 2].map(i => {
      const at = b.readUInt32LE(6 + i * 16 + 12);
      expect(b.subarray(at, at + 8).toString('hex'), 'each image is a PNG').toBe('89504e470d0a1a0a');
      return [b.readUInt8(6 + i * 16), pngInfo(b.subarray(at)).width];
    });
    expect(sizes).toEqual([[16, 16], [32, 32], [48, 48]]);
    expect(indexHtml).toContain('<link rel="icon" href="/favicon.ico?v=2" sizes="16x16 32x32 48x48" />');
    expect(pngInfo(icon('/icons/favicon-32.png'))).toEqual({ width: 32, height: 32, colourType: 6 });
  });

  it('draw the accent glyph on a flat near-black square, with no transparency and square corners', () => {
    // Decode the RGB rows (filter 0 on every row, as make-icons.ts writes them).
    for (const src of ['/icons/apple-touch-icon.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-1024.png', '/icons/icon-512-maskable.png']) {
      const b = icon(src);
      const { width, colourType } = pngInfo(b);
      expect(colourType, `${src}: opaque RGB`).toBe(2);
      const raw = inflateSync(b.subarray(b.indexOf('IDAT') + 4, b.indexOf('IEND') - 8));
      const px = (x: number, y: number) => [0, 1, 2].map(c => raw[y * (width * 3 + 1) + 1 + x * 3 + c]);
      for (const [x, y] of [[0, 0], [width - 1, 0], [0, width - 1], [width - 1, width - 1]]) {
        expect(px(x, y), `${src}: corner ${x},${y} is the background, not rounded away`).toEqual([0x0e, 0x0e, 0x10]);
      }
      // The hub ring's top sits at the middle column, a little below the centre; its colour is the accent.
      const mid = Math.round(width / 2);
      const accent = Array.from({ length: width }, (_, y) => px(mid, y)).filter(p => p[0] === 0xd9 && p[1] === 0x77 && p[2] === 0x57);
      expect(accent.length, `${src}: has the accent glyph`).toBeGreaterThan(width / 10);
    }
  });

  it('keep the maskable glyph inside the middle 80 % safe zone', () => {
    const b = icon('/icons/icon-512-maskable.png');
    const { width } = pngInfo(b);
    const raw = inflateSync(b.subarray(b.indexOf('IDAT') + 4, b.indexOf('IEND') - 8));
    let min = width, max = 0;
    for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
      if (raw[y * (width * 3 + 1) + 1 + x * 3] > 0x40) { min = Math.min(min, x, y); max = Math.max(max, x, y); }
    }
    expect(min).toBeGreaterThanOrEqual(width * 0.1);
    expect(max).toBeLessThanOrEqual(width * 0.9);
  });

  it('version the icon URLs and give the manifest an id, so installed apps refetch a new design', () => {
    expect(JSON.parse(manifestText).id).toBe('/');
    const urls = [...indexHtml.matchAll(/href="(\/(?:icons\/|favicon)[^"]+)"/g)].map(m => m[1]);
    expect(urls.length).toBeGreaterThanOrEqual(6);
    for (const u of [...urls, ...manifest.icons.map(i => i.src)]) expect(u, u).toMatch(/\?v=\d+$/);
  });

  it('list 192, 512 and 1024 in the manifest, and 180, 512 and 1024 as touch icons', () => {
    expect(manifest.icons.map(i => i.sizes + (i.purpose ?? ''))).toEqual(expect.arrayContaining(['192x192', '512x512', '1024x1024', '512x512maskable']));
    for (const s of ['180x180', '512x512', '1024x1024']) expect(indexHtml).toMatch(new RegExp(`rel="apple-touch-icon" sizes="${s}"`));
  });

  it('give the Mac Dock (Safari Add to Dock, Chrome or Edge installs) a 1024 px icon, so Retina does not scale up', () => {
    expect(manifest.icons.find(i => i.purpose !== 'maskable' && i.sizes === '1024x1024')?.src).toBe('/icons/icon-1024.png?v=2');
    expect(indexHtml).toContain('<link rel="apple-touch-icon" sizes="1024x1024" href="/icons/icon-1024.png?v=2" />');
    expect(pngInfo(icon('/icons/icon-1024.png'))).toEqual({ width: 1024, height: 1024, colourType: 2 });
  });

  it('give iOS an opaque 180 px touch icon and browsers an SVG tab icon', () => {
    expect(indexHtml).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png?v=2" />');
    expect(pngInfo(icon('/icons/apple-touch-icon.png'))).toEqual({ width: 180, height: 180, colourType: 2 });
    expect(indexHtml).toContain('<link rel="icon" type="image/svg+xml" href="/icons/icon.svg?v=2" />');
    expect(icon('/icons/icon.svg').toString('utf8')).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  });
});
