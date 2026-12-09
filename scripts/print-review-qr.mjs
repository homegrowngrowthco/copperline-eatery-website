#!/usr/bin/env node
// Builds the review QR code for the register (op #1893, Ian's answer "7 A" on
// claude-projects-ops #361): a customer scans it and lands on Google's "write a
// review" box for the restaurant.
//
// Writes:
//   public/print/review-qr.png   the code alone, 1200 px square
// The printable sheet that shows it, public/print/review-qr.html (four cards on
// US Letter in the site's own logo, fonts and colours, fonts self-hosted in
// public/print/fonts/), is written by hand and this script does not touch it.
//
// The link is GOOGLE_REVIEW_URL in src/data/restaurant.ts (built from the
// restaurant's place id, the same link the weekly Facebook post uses). After
// writing, the PNG is read back with jsqr and the script fails unless the code
// decodes to exactly that link.
//
// Rerun after the review link changes: node scripts/print-review-qr.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const r = await import(new URL('../src/data/restaurant.ts', import.meta.url));
const url = r.GOOGLE_REVIEW_URL;
if (!/^https:\/\/search\.google\.com\/local\/writereview\?placeid=[A-Za-z0-9_-]+$/.test(url || '')) {
  console.error(`::error::GOOGLE_REVIEW_URL is missing or not a Google write-review link: ${url}`);
  process.exit(1);
}

const pngFile = resolve(root, 'public/print/review-qr.png');

mkdirSync(dirname(pngFile), { recursive: true });

const buf = await QRCode.toBuffer(url, {
  type: 'png', errorCorrectionLevel: 'M', margin: 4, width: 1200,
  color: { dark: '#000000', light: '#ffffff' },
});
writeFileSync(pngFile, buf);

// Read the written file back and decode it.
const img = PNG.sync.read(readFileSync(pngFile));
const decoded = jsQR(new Uint8ClampedArray(img.data), img.width, img.height);
if (!decoded || decoded.data !== url) {
  console.error(`::error::read-back failed: decoded ${decoded ? JSON.stringify(decoded.data) : 'nothing'}, expected ${url}`);
  process.exit(1);
}

console.log(`wrote ${pngFile} (${img.width}x${img.height}); read-back OK: ${decoded.data}`);
