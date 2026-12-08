#!/usr/bin/env node
// Offline selftest for scripts/local-pack-check.mjs (op #1889). No network, no creds, no cost:
// it replays scripts/fixtures/local-pack-response.json, a fixture built from the response shape.
// The real proof is the next paid run (copperline-12wk-gate-2, 2027-02-22).
// Run: npm run qa:local-pack
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import {
  run, organicHost, isWrapped, ourOrganicMatch, summarizeSerp, freshenListings, summarizeAio, parseArgs, ENV_FILE,
} from './local-pack-check.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/local-pack-response.json', import.meta.url));
const fx = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const serpItems = fx.serp.tasks[0].result[0].items;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (err) {
    console.log(`FAIL ${name}\n     ${err.message}`);
    process.exitCode = 1;
  }
}
const capture = () => { const lines = []; return { lines, log: (s) => lines.push(String(s)) }; };

await test('a wrapped goto link is read through its breadcrumb', () => {
  const ours = serpItems.find((i) => i.rank_group === 3 && i.type === 'organic');
  assert.equal(isWrapped(ours), true);
  assert.equal(organicHost(ours), 'copperlineeatery.com');
  assert.equal(ourOrganicMatch(ours), 'breadcrumb');
});
await test('a Tripadvisor page about Copperline is not counted as our site', () => {
  const ta = serpItems.find((i) => i.rank_group === 2 && i.type === 'organic');
  assert.equal(ourOrganicMatch(ta), null);
});
await test('title fallback only when the link is wrapped and unreadable', () => {
  assert.equal(ourOrganicMatch({ type: 'organic', domain: 'google.com', url: 'https://google.com/goto?url=x', title: 'Copperline Eatery | Menu' }), 'title');
  assert.equal(ourOrganicMatch({ type: 'organic', domain: 'www.copperline-fans.org', url: 'https://www.copperline-fans.org/', title: 'Copperline Eatery fans' }), null);
  assert.equal(ourOrganicMatch({ type: 'organic', domain: 'copperlineeatery.com', url: 'https://copperlineeatery.com/', title: 'x' }), 'domain');
});
await test('the old bug: domain-only reading said absent; the fix finds rank 3', () => {
  const oldUsOrg = serpItems.filter((i) => i.type === 'organic').find((o) => o.domain?.includes('copperline'))?.rank_group ?? null;
  assert.equal(oldUsOrg, null, 'the fixture reproduces the 2026-11-21 failure');
  const s = summarizeSerp(serpItems);
  assert.equal(s.usOrg, 3);
  assert.equal(s.usOrgMatch, 'breadcrumb');
  assert.equal(s.usPack, 2);
  assert.equal(s.wrapped, 3);
  assert.equal(s.ai, true);
});
await test('listing counts come from the live pack where the business is there; others carry their database age', () => {
  const serp = { 'a|q': summarizeSerp(serpItems) };
  const raw = fx.listings.tasks[0].result[0].items.map((r) => ({ title: r.title, rating: r.rating.value, votes: r.rating.votes_count, dbUpdated: r.last_updated_time }));
  const l = freshenListings(raw, serp, '2026-12-08T12:00:00Z');
  const us = l.find((x) => x.title === 'Copperline Eatery');
  assert.equal(us.votes, 1131, 'live pack count, not the stale 1106');
  assert.equal(us.dbVotes, 1106);
  assert.equal(us.countsFrom, 'live pack');
  const bakery = l.find((x) => x.title === 'Sample Bakery');
  assert.equal(bakery.countsFrom, 'database, date unknown');
  assert.equal(bakery.votes, 60);
});
await test('AI Overview summary names Copperline from its text', () => {
  const a = summarizeAio(fx.aio.tasks[0].result[0].items);
  assert.equal(a.aio, true);
  assert.equal(a.aioMentionsUs, true);
  assert.equal(a.refs.length, 2);
  assert.deepEqual(summarizeAio([{ type: 'organic' }]), { aio: false, aioMentionsUs: false, refs: [] });
});
await test('--aio is off by default', () => {
  assert.equal(parseArgs([]).aio, false);
  assert.equal(parseArgs(['--aio']).aio, true);
});
await test('missing creds: the message names the absolute env-file path, and nothing is called', async () => {
  const { lines, log } = capture();
  const code = await run([], {}, log);
  assert.equal(code, 1);
  assert.ok(lines[0].includes(`--env-file=${ENV_FILE}`), lines[0]);
  assert.ok(!lines[0].includes('../../growth-engine'));
});
await test('fixture replay without --aio: no AI Overview pull, organic found, live counts shown', async () => {
  const { lines, log } = capture();
  const code = await run([`--fixture=${FIXTURE}`], {}, log);
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  assert.ok(!out.includes('=== AI Overviews'), 'no AI Overview section by default');
  assert.match(out, /breakfast near me\s+pack #2 {2}organic #3/);
  assert.ok(!/organic absent/.test(out));
  assert.match(out, />> Copperline Eatery.*\[live \(db 1106\)\]/);
  assert.match(out, /fixture replay, nothing written/);
});
await test('fixture replay with --aio: 4 queries x 2 devices', async () => {
  const { lines, log } = capture();
  const code = await run([`--fixture=${FIXTURE}`, '--aio'], {}, log);
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  assert.equal((out.match(/AI Overview, names Copperline/g) || []).length, 8);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ', all green'}`);
