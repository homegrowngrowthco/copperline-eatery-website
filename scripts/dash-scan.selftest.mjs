#!/usr/bin/env node
// Selftest for scripts/dash-scan.mjs (op #1952). Never touches the real tree:
// it copies the scan, its rule and the text files of src/ and public/ into a
// temp folder, runs the copied scan there as a child process (so the default
// folders and the exit code are tested too), then plants dashes in the COPY.
// Written with \u escapes so this file carries no dash characters itself.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { findDashes, hasDash } from './lib/dashes.mjs';
import { TEXT_EXTS } from './dash-scan.mjs';

const EM = '—';
const EN = '–';
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
}

// A temp copy of the scan plus the site's text files.
function makeCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'dash-scan-'));
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true });
  cpSync(join(repoRoot, 'scripts', 'dash-scan.mjs'), join(dir, 'scripts', 'dash-scan.mjs'));
  cpSync(join(repoRoot, 'scripts', 'lib', 'dashes.mjs'), join(dir, 'scripts', 'lib', 'dashes.mjs'));
  const textOnly = (src) => statSync(src).isDirectory() || TEXT_EXTS.has(extname(src).toLowerCase());
  for (const d of ['src', 'public']) cpSync(join(repoRoot, d), join(dir, d), { recursive: true, filter: textOnly });
  return dir;
}

function runScan(dir, args = []) {
  const r = spawnSync(process.execPath, [join(dir, 'scripts', 'dash-scan.mjs'), ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

const copy = makeCopy();
try {
  const base = runScan(copy);
  const scanned = Number((base.out.match(/of (\d+) scanned/) || [])[1]);

  test('the copied site tree scans clean (exit 0, 0 hits)', () => {
    assert.equal(base.code, 0, base.out);
    assert.match(base.out, /dash-scan: 0 hits in 0 files of \d+ scanned \(src, public\)/);
    assert.ok(scanned > 20, `only ${scanned} files scanned`);
  });

  test('an em dash planted in the copied home page fails the scan with file:line:column', () => {
    const page = join(copy, 'src', 'pages', 'index.astro');
    const original = readFileSync(page, 'utf8');
    writeFileSync(page, `${original}\n<p>Breakfast ${EM} lunch</p>\n`, 'utf8');
    const lastLine = original.split(/\r?\n/).length + 1;
    const r = runScan(copy);
    writeFileSync(page, original, 'utf8');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`src/pages/index\\.astro:${lastLine}:14: em dash`));
    assert.match(r.out, /1 hits in 1 files of/);
  });

  test('an en dash planted in a copied data file fails (menu, hours, specials live in src/data)', () => {
    const f = join(copy, 'src', 'data', 'specials.json');
    const original = readFileSync(f, 'utf8');
    writeFileSync(f, original.replace('{', `{"planted": "7${EN}2",`), 'utf8');
    const r = runScan(copy);
    writeFileSync(f, original, 'utf8');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /src\/data\/specials\.json:1:\d+: en dash/);
  });

  test('a dash in a component, a blog post and a public file is caught; entities too', () => {
    const planted = {
      [join(copy, 'src', 'components', 'Planted.astro')]: `<footer>Open daily ${EM} see hours</footer>\n`,
      [join(copy, 'src', 'content', 'blog', 'planted.md')]: `---\ntitle: x\n---\nPages 3${EN}5\n`,
      [join(copy, 'public', 'print', 'planted.html')]: '<p>a &mdash; b &#8211; c &#x2014; d</p>\n',
    };
    for (const [p, body] of Object.entries(planted)) writeFileSync(p, body, 'utf8');
    const r = runScan(copy);
    for (const p of Object.keys(planted)) rmSync(p);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /5 hits in 3 files of/);
    assert.match(r.out, /public\/print\/planted\.html:1:6: entity &mdash;/);
  });

  test('after the plants are removed the copy is clean again', () => {
    const r = runScan(copy);
    assert.equal(r.code, 0, r.out);
  });
} finally {
  rmSync(copy, { recursive: true, force: true });
}

test('plain hyphens, doubled hyphens, minus sign and smart quotes are not dashes', () => {
  const clean = 'A well-known 90-day plan, pages 3-5, x--y, minus − 1, ‘quote’ “quote”, &rsaquo; &#9733;';
  assert.equal(findDashes(clean).length, 0);
});

test('every entity spelling is caught', () => {
  for (const ent of ['&mdash;', '&ndash;', '&MDash;', '&#8212;', '&#8211;', '&#x2014;', '&#X2013;', '&#x02014;', '&#08212;']) {
    assert.ok(hasDash(`a ${ent} b`), `not caught: ${ent}`);
  }
});

test('hasDash gives the same answer on repeated calls (no shared regex state)', () => {
  const s = `x${EM}y`;
  assert.equal(hasDash(s), true);
  assert.equal(hasDash(s), true);
});

test('a missing folder exits 2, not 0', () => {
  const r = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'dash-scan.mjs'), 'no/such/dir'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

console.log(failed ? `dash-scan selftest: ${failed} FAILED` : 'dash-scan selftest: all passed');
process.exit(failed ? 1 : 0);
