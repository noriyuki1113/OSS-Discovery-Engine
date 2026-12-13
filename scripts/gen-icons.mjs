// Renders the PNG app icons from SVG (run manually when the icon changes: node scripts/gen-icons.mjs).
// iOS ignores SVG apple-touch-icons and needs full-bleed squares; Android maskable icons keep content inside the
// central 80% safe zone.
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const mark = (scale) => `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)"><circle cx="256" cy="256" r="150" fill="none" stroke="#7c9bff" stroke-width="28"/><circle cx="256" cy="256" r="62" fill="#38d9a9"/><path d="M256 70v60M256 382v60M70 256h60M382 256h60" stroke="#7c9bff" stroke-width="20" stroke-linecap="round"/></g>`;
const svg = (rounded, scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" ${rounded ? 'rx="112"' : ''} fill="#0b0f17"/>${mark(scale)}</svg>`;
const out = [
  ['icon-192.png', 192, svg(true, 1)],
  ['icon-512.png', 512, svg(true, 1)],
  ['icon-maskable-512.png', 512, svg(false, 0.78)],
  ['apple-touch-icon.png', 180, svg(false, 0.86)],
];
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [name, size, s] of out) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${s.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  writeFileSync(`src/web/icons/${name}`, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }));
  console.log('wrote', name);
}
await browser.close();
