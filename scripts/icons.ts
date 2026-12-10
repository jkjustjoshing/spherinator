/**
 * Regenerate the app icons from one SVG design ("Meadow + Sky" palette).
 *
 *   pnpm icons
 *
 * Writes public/icon.svg (rounded, for browsers) and the PNG/ICO sizes the
 * manifest and iOS use. Full-bleed variants have no rounded corners (iOS and
 * Android apply their own mask); the maskable one keeps the artwork inside
 * the central safe zone.
 */
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BG_TOP = '#f4faf6';
const BG_BOTTOM = '#d6e8dd';
const GREEN = '#0e8a63';
const SKY = '#2b8fe0';

/** Artwork in a 512 box; `scale` shrinks it around the center (maskable safe zone). */
function svg({ rounded, scale = 1 }: { rounded: boolean; scale?: number }): string {
  const t = `translate(256 256) scale(${scale}) translate(-256 -256)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${BG_TOP}"/>
      <stop offset="1" stop-color="${BG_BOTTOM}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="${rounded ? 112 : 0}" fill="url(#bg)"/>
  <g transform="${t}">
    <g fill="none" stroke="${GREEN}" stroke-width="20" stroke-linecap="round">
      <circle cx="256" cy="256" r="156"/>
      <ellipse cx="256" cy="256" rx="156" ry="54"/>
      <ellipse cx="256" cy="256" rx="62" ry="156"/>
    </g>
    <circle cx="366" cy="146" r="40" fill="${SKY}" stroke="#ffffff" stroke-width="14"/>
  </g>
</svg>
`;
}

/** ICO container holding a single PNG image. */
function ico(png: Buffer, size: number): Buffer {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); // reserved
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(1, 4); // one image
  head.writeUInt8(size, 6);
  head.writeUInt8(size, 7);
  head.writeUInt8(0, 8); // palette
  head.writeUInt8(0, 9); // reserved
  head.writeUInt16LE(1, 10); // planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18); // offset of the image data
  return Buffer.concat([head, png]);
}

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(markup: string, size: number): Promise<Buffer> {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${markup.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
  );
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}

writeFileSync('public/icon.svg', svg({ rounded: true }));
const full = svg({ rounded: false });
writeFileSync('public/pwa-64x64.png', await render(full, 64));
writeFileSync('public/pwa-192x192.png', await render(full, 192));
writeFileSync('public/pwa-512x512.png', await render(full, 512));
writeFileSync('public/apple-touch-icon-180x180.png', await render(full, 180));
writeFileSync('public/maskable-icon-512x512.png', await render(svg({ rounded: false, scale: 0.74 }), 512));
writeFileSync('public/favicon.ico', ico(await render(svg({ rounded: true }), 32), 32));
await browser.close();
console.log('icons written to public/');
