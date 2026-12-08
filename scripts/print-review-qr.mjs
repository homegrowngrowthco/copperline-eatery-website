#!/usr/bin/env node
// Builds the review QR code for the register (op #1893, Ian's answer "7 A" on
// claude-projects-ops #361): a customer scans it and lands on Google's "write a
// review" box for the restaurant.
//
// Writes:
//   public/print/review-qr.png   the code alone, 1200 px square
//   public/print/review-qr.html  a printable card, about 4 by 4 inches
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
const htmlFile = resolve(root, 'public/print/review-qr.html');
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

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review QR card, The Copperline Eatery</title>
<style>
  @page { size: letter; margin: 0.5in; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; }
  .card { width: 4in; height: 4in; border: 1px dashed #999; margin: 0 auto; padding: 0.2in; text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; }
  .card p { margin: 0; }
  .ask { font-size: 15pt; font-weight: bold; line-height: 1.2; }
  .card img { width: 2.6in; height: 2.6in; margin: 0.08in 0; }
  .name { font-size: 11pt; }
  .help { max-width: 6in; margin: 0.4in auto 0; font-size: 10pt; color: #333; }
  @media print { .help { display: none; } }
</style>
</head>
<body>
<div class="card">
<p class="ask">Enjoyed your meal?<br>Scan to leave us a Google review</p>
<img src="/print/review-qr.png" alt="QR code that opens the Google review box for The Copperline Eatery">
<p class="name">Thank you! The Copperline Eatery</p>
</div>
<p class="help">Print this page (Ctrl+P), cut along the dashed line and tape the card by the register. Test it once: scan it with a phone camera; it should open the Google box for writing a review of The Copperline Eatery. This line does not print.</p>
</body>
</html>
`;
writeFileSync(htmlFile, html);
console.log(`wrote ${pngFile} (${img.width}x${img.height}) and ${htmlFile}; read-back OK: ${decoded.data}`);
