// Offline selftest for the specials intake rules in netlify/functions/lib/specials.ts
// (op #1934): how long a board waits for its YES, and which date a late YES
// stamps on the board. Bundles the lib with esbuild (as fn-check.mjs does) and
// calls the pure helpers only: no Blobs, no GitHub, no email, no network.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const outDir = mkdtempSync(join(tmpdir(), 'specials-intake-'));
const outfile = join(outDir, 'specials.mjs');
await build({
  entryPoints: ['netlify/functions/lib/specials.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile,
  logLevel: 'error',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const lib = await import(pathToFileURL(outfile).href);

let pass = 0;
let fail = 0;
function check(name, ok) {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
}

const DAY = 24 * 60 * 60 * 1000;

check('a board waits 7 days for its YES (was 24 hours)', lib.PENDING_TTL_MS === 7 * DAY);

// The 2026-12-12 case: web form at 11:01 UTC Saturday, YES on Monday.
const sat = '2026-12-12T11:01:07.259Z';
const prevBoard = '2026-12-05T13:05:00.550Z';
const mon = new Date('2026-12-14T15:00:00Z');
check('a late YES dates the board to the day it was sent in', lib.publishedAt(sat, prevBoard, mon) === sat);

// Within the window, through the next Friday.
check('a YES six days later still keeps the submit date', lib.publishedAt(sat, prevBoard, new Date('2026-12-18T20:00:00Z')) === sat);

// Past the window: now (the purge would have removed it anyway).
const late = new Date('2026-12-20T12:00:00Z');
check('past the 7-day window the publish is stamped now', lib.publishedAt(sat, prevBoard, late) === late.toISOString());

// Never put an earlier date on top of a newer board.
const newer = '2026-12-13T09:00:00.000Z';
check('a batch older than the current board is stamped now, not back-dated', lib.publishedAt(sat, newer, mon) === mon.toISOString());

check('no submit time (staff auto-publish) = now', lib.publishedAt(undefined, prevBoard, mon) === mon.toISOString());
check('a bad submit time = now', lib.publishedAt('not a date', prevBoard, mon) === mon.toISOString());
check('a submit time in the future = now', lib.publishedAt('2026-12-15T00:00:00Z', prevBoard, mon) === mon.toISOString());
check('no previous board: the submit date is kept', lib.publishedAt(sat, undefined, mon) === sat);

// Board photo content type: metadata first, then the key's extension.
check('board type: stored metadata wins', lib.boardContentType('2026-12-12-x.jpg', 'image/png') === 'image/png');
check('board type: a hand-stored .jpg with no metadata is image/jpeg', lib.boardContentType('2026-12-12-x.jpg', undefined) === 'image/jpeg');
check('board type: .webp and .png by extension', lib.boardContentType('a.webp', undefined) === 'image/webp' && lib.boardContentType('a.PNG', undefined) === 'image/png');
check('board type: unknown extension stays octet-stream', lib.boardContentType('a.bin', undefined) === 'application/octet-stream');

// Board text never carries an em or en dash into specials.json (op #1952: the
// build's dash scan would fail and the approved board would not publish).
const EM = '—';
const EN = '–';
const DASHES = /[–—]|&(?:mdash|ndash);/i;
const extracted = lib.parseExtractionResult(JSON.stringify({
  confidence: 95,
  specials: [
    { name: `Soup ${EM} Clam Chowder`, description: `Cup or bowl${EN}served hot`, price: `$5${EN}$8` },
    { name: 'Western Omelet', description: `3 eggs ${EM} peppers, onions, ham`, price: '$12.99' },
    { name: `${EM}`, description: null, price: null },
  ],
}));
check('dash cleanup: a price range becomes "to"', extracted.specials[0].price === '$5 to $8');
check('dash cleanup: an aside in a name becomes a comma', extracted.specials[0].name === 'Soup, Clam Chowder');
check('dash cleanup: an unspaced aside becomes a comma', extracted.specials[0].description === 'Cup or bowl, served hot');
check('dash cleanup: an item with no dash keeps its words and price', extracted.specials[1].name === 'Western Omelet' && extracted.specials[1].price === '$12.99');
check('dash cleanup: an item that was only a dash is dropped', extracted.specials.length === 2);
check('dash cleanup: no dash survives anywhere in the extraction', !DASHES.test(JSON.stringify(extracted)));
const corrected = lib.parseCorrectionResult(JSON.stringify({ specials: [{ name: `Hash 7&mdash;11am`, description: null, price: null }] }));
check('dash cleanup: corrections are cleaned too (entity form, a time range)', corrected.specials[0].name === 'Hash 7 to 11am');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
