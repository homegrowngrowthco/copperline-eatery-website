#!/usr/bin/env node
// Dash scan (op #1952, rule test E1 row 29): fails the build on an em or en
// dash anywhere in what the site publishes. The rule itself (characters and
// entities) is scripts/lib/dashes.mjs, shared with scripts/blog-gates.mjs.
//
// What it reads: every text file under src/ (pages, blog posts, data files,
// components, layouts, client scripts, styles) and public/ (served as-is,
// including the printable sheets). No comment parsing: a code comment fails
// too, because comments inside inline scripts ship in every page's HTML and a
// parser that tells them apart would be a second thing to get wrong.
// Not read: netlify/functions (emails and API replies, not pages), scripts/,
// docs and audits.
//
// Usage: node scripts/dash-scan.mjs [dir ...]   (default: src public)
// Prints file:line:column for every hit and a summary line
// "dash-scan: X hits in Y files of Z scanned (...)"; exits 1 on any hit,
// 2 on a missing folder, 0 when clean. Runs as `prebuild`, so every
// `npm run build` (deploy, weekly post publish, Netlify) runs it first.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findDashes, describeDash } from './lib/dashes.mjs';

export const DEFAULT_DIRS = ['src', 'public'];

export const TEXT_EXTS = new Set([
  '.astro', '.md', '.mdx', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx',
  '.json', '.yaml', '.yml', '.html', '.htm', '.txt', '.css', '.svg', '.xml',
  '.webmanifest',
]);

export function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile() && TEXT_EXTS.has(extname(e.name).toLowerCase())) out.push(p);
  }
  return out.sort();
}

export function scanDirs(dirs, root) {
  const files = dirs.flatMap((d) => walk(resolve(root, d)));
  const results = [];
  for (const f of files) {
    const hits = findDashes(readFileSync(f, 'utf8'));
    if (hits.length) results.push({ file: relative(root, f).split('\\').join('/'), hits });
  }
  return { scanned: files.length, results };
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const dirs = args.length ? args : DEFAULT_DIRS;
  for (const d of dirs) {
    let ok = false;
    try {
      ok = statSync(resolve(root, d)).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) {
      console.error(`dash-scan: not a directory: ${d}`);
      process.exit(2);
    }
  }
  const { scanned, results } = scanDirs(dirs, root);
  let total = 0;
  for (const r of results) {
    for (const h of r.hits) {
      console.log(`${r.file}:${h.line}:${h.col}: ${describeDash(h.match)}`);
      total += 1;
    }
  }
  console.log(`dash-scan: ${total} hits in ${results.length} files of ${scanned} scanned (${dirs.join(', ')})`);
  if (total > 0) {
    console.error(
      'dash-scan: FAIL. Rewrite each flagged sentence: "to" for a range (hours, dates, prices), ' +
        'a comma, a colon, parentheses or two sentences for an aside. Never swap in a spaced hyphen.',
    );
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
