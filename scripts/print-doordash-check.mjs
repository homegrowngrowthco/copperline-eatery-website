#!/usr/bin/env node
// Builds public/print/doordash-menu-check.html (op #1889): a printable check sheet of every
// breakfast and lunch item in src/data/menuData.json, grouped as the site groups them, with the
// site price, a short description, a tick box and a line to write the DoorDash price. Dad holds it
// against the DoorDash menu (tablet or app) and marks what differs. Claude cannot read DoorDash,
// so this is a sheet to fill in by hand, not a diff.
// Catering sections are left out (catering is quoted and ordered directly, not on DoorDash).
// Rerun after a menu change: node scripts/print-doordash-check.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const menu = JSON.parse(readFileSync(resolve(root, 'src/data/menuData.json'), 'utf8'));
const outFile = resolve(root, 'public/print/doordash-menu-check.html');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'with', 'of', 'on', 'in', 'our', 'your', 'choice', 'classic', 'sandwich', 'served', 'cooked', 'way', 'generous', 'portion']);
const words = (s) => String(s || '').toLowerCase().match(/[a-z]+/g) || [];

// Short form of a description: drop the part the section note already says, drop it entirely
// when it only repeats the item name, otherwise cut it at about 30 characters on a word.
export function shortDesc(item, section) {
  let d = String(item.description || '').trim();
  d = d.replace(/,?\s*served with French fries and pickles\.?$/i, '').replace(/\.$/, '').trim();
  if (!d) return '';
  const nameWords = new Set(words(item.name));
  const dw = words(d).filter((w) => !STOP.has(w));
  if (dw.length === 0 || dw.filter((w) => nameWords.has(w)).length / dw.length >= 0.5) return '';
  d = d.replace(/^(a|an)\s+/i, '');
  d = d.charAt(0).toLowerCase() + d.slice(1);
  if (d.length <= 30) return d;
  const cut = d.slice(0, 30);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,\s]+$/, '') + '…';
}

const money = (p) => (/^\d+(\.\d+)?$/.test(String(p).trim()) ? `$${Number(p).toFixed(2)}` : String(p || ''));

const sections = menu.sections.filter((s) => s.service !== 'catering');
const leftOut = menu.sections.filter((s) => s.service === 'catering');
const count = sections.reduce((n, s) => n + s.items.length, 0);

const body = sections.map((s) => {
  const rows = s.items.map((i) => {
    const d = shortDesc(i, s);
    return `<li><span class="box"></span><span class="name">${esc(i.name)}${d ? ` <span class="desc">${esc(d)}</span>` : ''}</span><span class="price">${esc(money(i.price))}</span><span class="dd"></span></li>`;
  }).join('\n');
  return `<section><h2>${esc(s.name)}</h2>${s.note ? `<p class="note">${esc(s.note)}</p>` : ''}<ul>\n${rows}\n</ul></section>`;
}).join('\n');

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DoorDash menu check sheet, The Copperline Eatery</title>
<style>
  @page { size: letter; margin: 0.35in 0.4in; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; margin: 0; font-size: 10pt; line-height: 1.15; }
  header { border-bottom: 2px solid #000; padding-bottom: 4pt; margin-bottom: 6pt; }
  h1 { font-size: 15pt; margin: 0 0 2pt; }
  .how { font-size: 10.5pt; margin: 0; }
  .how b { white-space: nowrap; }
  main { column-count: 2; column-gap: 0.3in; column-rule: 1px solid #999; }
  section { break-inside: auto; }
  h2 { font-size: 11.5pt; margin: 4pt 0 1pt; padding: 0.5pt 3pt; background: #e6e6e6; break-after: avoid; }
  .note { font-size: 8.5pt; margin: 0 0 1pt 3pt; font-style: italic; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: baseline; gap: 4pt; padding: 1.2pt 0; border-bottom: 1px dotted #bbb; break-inside: avoid; }
  .box { flex: 0 0 9pt; height: 9pt; border: 1.2px solid #000; align-self: center; }
  .name { flex: 1 1 auto; font-weight: bold; }
  .desc { font-weight: normal; font-size: 8.5pt; color: #333; }
  .price { flex: 0 0 auto; font-weight: bold; min-width: 34pt; text-align: right; }
  .dd { flex: 0 0 38pt; border-bottom: 1px solid #000; height: 10pt; }
  footer { margin-top: 6pt; font-size: 8.5pt; border-top: 1px solid #000; padding-top: 3pt; }
  @media screen { body { max-width: 8.5in; margin: 0.3in auto; padding: 0 0.3in; } }
</style>
</head>
<body>
<header>
<h1>DoorDash menu check: The Copperline Eatery</h1>
<p class="how">Hold this next to the DoorDash menu (tablet or app). <b>Same item, same price:</b> tick the box. <b>Price different:</b> write the DoorDash price on the line. <b>Not on DoorDash:</b> circle it. <b>On DoorDash but not here:</b> write it on the back.</p>
</header>
<main>
${body}
</main>
<footer>The website's menu: ${count} breakfast and lunch items, made from the site menu file (menuData.json) on ${new Date().toISOString().slice(0, 10)}. Catering is left out (${leftOut.map((s) => esc(s.name)).join(', ')}). Give the marked sheet to Ian; he fixes the website or DoorDash to match.</footer>
</body>
</html>
`;

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, html);
console.log(`wrote ${outFile}: ${sections.length} sections, ${count} items (catering left out: ${leftOut.length} sections)`);
