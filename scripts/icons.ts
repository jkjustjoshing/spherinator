/**
 * Regenerate the app icons from one SVG design ("Meadow + Sky" palette).
 *
 *   pnpm icons
 *
 * Writes public/icon.svg (rounded, for browsers) and the PNG/ICO sizes the
 * manifest and iOS use. Full-bleed variants have no rounded corners (iOS and
 * Android apply their own mask); the maskable one keeps the artwork inside
 * the central safe zone. Also renders public/og-image.png, the 1200x630
 * social share card referenced by the Open Graph / Twitter meta tags, and the
 * iOS launch screens (public/splash/), whose <link> tags it writes into
 * index.html between the SPLASH markers.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const BG_TOP = '#f4faf6';
const BG_BOTTOM = '#d6e8dd';
const GREEN = '#0e8a63';
const GREEN_LIGHT = '#2fb487';
const DEEP = '#0b6b4d';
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
    <linearGradient id="ball" x1="0.2" y1="0.1" x2="0.85" y2="0.95">
      <stop offset="0" stop-color="${GREEN_LIGHT}"/>
      <stop offset="0.55" stop-color="${GREEN}"/>
      <stop offset="1" stop-color="${SKY}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="${rounded ? 112 : 0}" fill="url(#bg)"/>
  <g transform="${t}">
    <!-- Viewfinder corners framing the sphere -->
    <g fill="none" stroke="${DEEP}" stroke-width="22" stroke-linecap="round" stroke-linejoin="round">
      <path d="M96 170 V120 a24 24 0 0 1 24 -24 H170"/>
      <path d="M342 96 H392 a24 24 0 0 1 24 24 V170"/>
      <path d="M416 342 V392 a24 24 0 0 1 -24 24 H342"/>
      <path d="M170 416 H120 a24 24 0 0 1 -24 -24 V342"/>
    </g>
    <circle cx="256" cy="256" r="118" fill="url(#ball)"/>
    <g fill="none" stroke="#ffffff" stroke-width="10">
      <ellipse cx="256" cy="256" rx="118" ry="36" stroke-opacity="0.55"/>
      <ellipse cx="256" cy="256" rx="44" ry="118" stroke-opacity="0.35"/>
    </g>
  </g>
</svg>
`;
}

/** 1200x630 social share card: icon beside the name, tagline, and selling points. */
function shareCard(): string {
  const icon = svg({ rounded: true }).replace('<svg ', '<svg width="340" height="340" ');
  const chip = (text: string) =>
    `<div style="padding:12px 22px;border-radius:999px;background:rgba(14,138,99,0.12);color:#0b7553;font-size:26px;font-weight:600;white-space:nowrap">${text}</div>`;
  return `<div style="width:1200px;height:630px;box-sizing:border-box;display:flex;align-items:center;gap:64px;padding:0 80px;
    background:linear-gradient(135deg, ${BG_TOP} 0%, ${BG_BOTTOM} 100%);
    font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,system-ui,sans-serif;color:#13261d">
  <div style="flex:none;filter:drop-shadow(0 24px 48px rgba(20,45,32,0.18))">${icon}</div>
  <div style="display:flex;flex-direction:column;gap:20px;min-width:0">
    <div style="font-size:88px;font-weight:800;letter-spacing:-0.03em;line-height:1">Spherinator</div>
    <div style="font-size:40px;font-weight:500;line-height:1.25;color:#557064">Make 360° photo spheres<br/>right in your browser.</div>
    <div style="display:flex;flex-wrap:wrap;gap:12px;margin-top:8px">
      ${chip('Nothing to install')}${chip('Photos never leave your phone')}${chip('Free and no ads')}
    </div>
    <div style="margin-top:6px;font-size:28px;font-weight:700;color:${GREEN}">spherinator.app</div>
  </div>
</div>`;
}

/**
 * iOS shows apple-touch-startup-image while a home-screen app launches; it only
 * uses one whose media query matches the device exactly. Portrait only (the
 * manifest locks orientation). CSS width, height, device pixel ratio.
 */
const SPLASH_DEVICES: [number, number, number][] = [
  [440, 956, 3], // iPhone 16 Pro Max
  [402, 874, 3], // iPhone 16 Pro
  [430, 932, 3], // iPhone 14 Pro Max, 15 Plus/Pro Max, 16 Plus
  [393, 852, 3], // iPhone 14 Pro, 15, 15 Pro, 16
  [428, 926, 3], // iPhone 12/13 Pro Max, 14 Plus
  [390, 844, 3], // iPhone 12, 13, 14, 16e
  [375, 812, 3], // iPhone X, XS, 11 Pro, 12/13 mini
  [414, 896, 3], // iPhone XS Max, 11 Pro Max
  [414, 896, 2], // iPhone XR, 11
  [414, 736, 3], // iPhone 6/7/8 Plus
  [375, 667, 2], // iPhone 6/7/8, SE 2/3
  [320, 568, 2], // iPhone SE 1
  [1024, 1366, 2], // iPad Pro 12.9"/13"
  [834, 1194, 2], // iPad Pro 11"
  [820, 1180, 2], // iPad Air 10.9"
  [810, 1080, 2], // iPad 10.2"
  [768, 1024, 2], // iPad mini, older iPads
  [744, 1133, 2], // iPad mini 6
];

/** Launch screen matching the in-page splash in index.html: icon over the name. */
function splashScreen(w: number, h: number): string {
  const size = Math.round(Math.min(w, h) * 0.3);
  const icon = svg({ rounded: true }).replace('<svg ', `<svg width="${size}" height="${size}" `);
  return `<div style="width:${w}px;height:${h}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;
    background:#e9f1ec;color:#13261d;
    font:700 ${Math.round(size * 0.23)}px/1 -apple-system,BlinkMacSystemFont,'SF Pro Display','Segoe UI',Roboto,system-ui,sans-serif;letter-spacing:-0.02em">
  <div style="filter:drop-shadow(0 16px 32px rgba(20,45,32,0.18))">${icon}</div>Spherinator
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

// CHROMIUM_PATH: use a preinstalled browser when Playwright's own isn't downloaded.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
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

mkdirSync('public/splash', { recursive: true });
const links: string[] = [];
for (const [w, h, dpr] of SPLASH_DEVICES) {
  const file = `splash/apple-splash-${w * dpr}x${h * dpr}.png`;
  // Device scale is fixed per context, so render each size in its own.
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  const p = await ctx.newPage();
  await p.setContent(`<html><body style="margin:0">${splashScreen(w, h)}</body></html>`);
  writeFileSync(`public/${file}`, await p.screenshot());
  await ctx.close();
  links.push(
    `    <link rel="apple-touch-startup-image" href="/${file}" media="(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)" />`,
  );
}
const html = readFileSync('index.html', 'utf8');
const block = /(<!-- SPLASH:START[^>]*-->\n)[\s\S]*?(\s*<!-- SPLASH:END -->)/;
if (!block.test(html)) throw new Error('index.html is missing the SPLASH markers');
writeFileSync('index.html', html.replace(block, `$1${links.join('\n')}$2`));

await browser.close();
console.log('icons, share card and iOS launch screens written to public/');
