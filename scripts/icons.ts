/**
 * Regenerate the app icons from one SVG design ("Meadow + Sky" palette).
 *
 *   pnpm icons
 *
 * Writes public/icon.svg (rounded, for browsers) and the PNG/ICO sizes the
 * manifest and iOS use. Full-bleed variants have no rounded corners (iOS and
 * Android apply their own mask); the maskable one keeps the artwork inside
 * the central safe zone. Also renders public/og-image.png, the 1200x630
 * social share card referenced by the Open Graph / Twitter meta tags.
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

/** 1200x630 social share card: icon artwork beside the name and tagline. */
function shareCard(): string {
  const icon = svg({ rounded: true }).replace('<svg ', '<svg width="360" height="360" ');
  return `<div style="width:1200px;height:630px;box-sizing:border-box;display:flex;align-items:center;gap:72px;padding:0 96px;
    background:linear-gradient(135deg, ${BG_TOP} 0%, ${BG_BOTTOM} 100%);
    font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,system-ui,sans-serif;color:#13261d">
  <div style="flex:none;filter:drop-shadow(0 24px 48px rgba(20,45,32,0.18))">${icon}</div>
  <div style="display:flex;flex-direction:column;gap:20px">
    <div style="font-size:92px;font-weight:800;letter-spacing:-0.03em;line-height:1">Spherinator</div>
    <div style="font-size:40px;font-weight:500;line-height:1.25;color:#557064">Take 360° photo spheres<br/>right from your phone.</div>
    <div style="margin-top:16px;font-size:30px;font-weight:700;color:${GREEN}">spherinator.app</div>
  </div>
</div>`;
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
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(`<html><body style="margin:0">${shareCard()}</body></html>`);
writeFileSync('public/og-image.png', await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }));
writeFileSync('public/favicon.ico', ico(await render(svg({ rounded: true }), 32), 32));
await browser.close();
console.log('icons and share card written to public/');
