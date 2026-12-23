#!/usr/bin/env node
// The icons of the Calimero productivity apps, as the brand book draws an app
// icon: a blue square with one white mark at about 56% of its width. The mark is
// a 2px line icon (Lucide, ISC licence), so the apps read as one set and still
// tell apart. Writes, for each app, every icon file its app/public already has,
// and the copy Hyperfeed's launcher shows.
//
//   node scripts/brand-icons.mjs
//
// The PNGs are square to the edge, because the systems that show them cut their
// own corners (scripts/check-app-icons.py); only the SVGs round theirs.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'e2e/cross-app/package.json'));
const { chromium } = require('@playwright/test');

const BLUE = '#2b6be4';

const MARKS = {
  // lucide calendar-days
  calendar:
    '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/><path d="M16 18h.01"/>',
  // lucide message-circle
  chat:
    '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/>',
  // lucide funnel
  crm:
    '<path d="M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"/>',
  // lucide pen-tool
  design:
    '<path d="M15.707 21.293a1 1 0 0 1-1.414 0l-1.586-1.586a1 1 0 0 1 0-1.414l5.586-5.586a1 1 0 0 1 1.414 0l1.586 1.586a1 1 0 0 1 0 1.414z"/><path d="m18 13-1.375-6.874a1 1 0 0 0-.746-.776L3.235 2.028a1 1 0 0 0-1.207 1.207L5.35 15.879a1 1 0 0 0 .776.746L13 18"/><path d="m2.3 2.3 7.286 7.286"/><circle cx="11" cy="11" r="2"/>',
  // lucide file-text
  docs:
    '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  // lucide clipboard-list
  forms:
    '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
  // lucide circle-check
  'issue-tracker':
    '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  // lucide lock-keyhole
  pass:
    '<circle cx="12" cy="16" r="1"/><rect x="3" y="10" width="18" height="12" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3"/>',
  // lucide table-2
  sheets:
    '<path d="M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18"/>',
  // lucide signature
  sign:
    '<path d="m21 17-2.156-1.868A.5.5 0 0 0 18 15.5v.5a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1c0-2.545-3.991-3.97-8.5-4a1 1 0 0 0 0 5c4.153 0 4.745-11.295 5.708-13.5a2.5 2.5 0 1 1 3.31 3.284"/><path d="M3 21h18"/>',
};

/** Hyperfeed's name for an app, where it is not the directory's. */
const LAUNCHER = { 'issue-tracker': 'issues' };

const svg = (mark, radius) =>
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
  `<rect width="512" height="512"${radius ? ` rx="${radius}"` : ''} fill="${BLUE}"/>` +
  '<g transform="translate(112 112) scale(12)" fill="none" stroke="#ffffff" stroke-width="2" ' +
  `stroke-linecap="round" stroke-linejoin="round">${mark}</g></svg>\n`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage();

async function png(source, size) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`);
  return page.screenshot();
}

/** An .ico holding one PNG. */
function ico(image, size) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.writeUInt8(size, 6);
  head.writeUInt8(size, 7);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(image.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, image]);
}

for (const [app, mark] of Object.entries(MARKS)) {
  const square = svg(mark, 0);
  const dir = join(ROOT, 'apps', `mero-${app}`, 'app/public');
  for (const folder of [dir, join(dir, 'icons')]) {
    if (!existsSync(folder)) continue;
    for (const file of readdirSync(folder)) {
      const size = file === 'apple-touch-icon.png' ? 180 : Number(/^(?:icon|maskable)-(\d+)(?:x\d+)?\.png$/.exec(file)?.[1]);
      if (size) writeFileSync(join(folder, file), await png(square, size));
      else if (['favicon.svg', 'icon.svg', 'logo.svg'].includes(file)) writeFileSync(join(folder, file), svg(mark, 112));
      else if (file === 'favicon.ico') writeFileSync(join(folder, file), ico(await png(square, 48), 48));
    }
  }
  writeFileSync(join(ROOT, 'apps/hyperfeed/app/public/app-icons', `${LAUNCHER[app] ?? app}.png`), await png(square, 128));
}
await browser.close();
