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
import { MARKS, svg } from './brand-marks.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'e2e/cross-app/package.json'));
const { chromium } = require('@playwright/test');

/** Hyperfeed's name for an app, where it is not the directory's. */
const LAUNCHER = { 'issue-tracker': 'issues' };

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
