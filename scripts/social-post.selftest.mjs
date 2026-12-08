#!/usr/bin/env node
// Offline selftest for the specials social post (op #1658, Facebook only and
// the rewritten caption since op #1889): caption builder, ISO week key,
// idempotency, staleness, dry run, and a live run against a mocked Graph API
// and mocked git. No network: fetch and git are stubs that fail the test if
// anything unexpected is called. Run: npm run qa:social

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildCaption, isoWeek, plan, imageFor, cleanText, plainDesc, longDate, parseLsRemoteTags, tagName,
  formatItem, wentUpDate, weekendHours,
  CAPTION_MAX, HASHTAGS, ALL_PLATFORMS,
} from './lib/social-post.mjs';
import { main, loadFacts } from './social-post.mjs';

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

const board = {
  updatedAt: '2026-11-14T11:13:15.654Z',
  specials: [
    { name: 'Roast Beef Hash', description: 'w/ 2 eggs + toast', price: '$12.25' },
    { name: 'Pineapple French Toast', description: null, price: '$9.50' },
    { name: 'Pulled Pork Omelet', description: null, price: null },
  ],
  board: { key: '2026-11-14-522feff0-3a55-4a0c-94b0-31e2f0388c7e.jpg', contentType: 'image/jpeg' },
};
const FACTS = {
  street: '409 Broadway',
  town: 'Chicopee',
  hours: [
    { dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], opens: '06:00', closes: '14:00' },
    { dayOfWeek: 'Saturday', opens: '06:00', closes: '13:30' },
    { dayOfWeek: 'Sunday', opens: '07:00', closes: '13:00' },
  ],
  googleReviewUrl: 'https://search.google.com/local/writereview?placeid=TESTPLACE',
  yelpUrl: 'https://www.yelp.com/biz/test-yelp-page',
};
const GOOGLE_LINE = `If you have a minute, a Google review helps us a lot: ${FACTS.googleReviewUrl}`;
const YELP_LINE = `If you have a minute, a Yelp review helps us a lot: ${FACTS.yelpUrl}`;
const reviewLinks = (c) => (c.match(/https:\/\/(search\.google\.com\/local\/writereview|www\.yelp\.com\/biz)\S*/g) || []).length;
const NOW = new Date('2026-11-14T15:00:00Z');
const EN = String.fromCharCode(0x2013);
const EM = String.fromCharCode(0x2014);
const DASHES = new RegExp(`[${EN}${EM}]`);

const noFetch = async (url) => { throw new Error(`unexpected network call: ${url}`); };
const noGit = (args) => { throw new Error(`unexpected git call: ${args.join(' ')}`); };
const capture = () => { const lines = []; return { lines, log: (s) => lines.push(String(s)) }; };
const fixtureFile = (data) => {
  const dir = mkdtempSync(join(tmpdir(), 'social-post-'));
  const f = join(dir, 'specials.json');
  writeFileSync(f, JSON.stringify(data));
  return f;
};

// Caption builder
await test('caption: date, every item, address, weekend hours, one review link, hashtags last, no dashes', () => {
  const c = buildCaption(board, { facts: FACTS });
  assert.match(c, /^New Specials: November 14\n\n• /);
  assert.ok(c.includes('• Roast Beef Hash with 2 eggs and toast, $12.25'));
  assert.ok(c.includes('• Pineapple French Toast, $9.50'));
  assert.ok(c.includes('• Pulled Pork Omelet\n'), 'a null price adds nothing');
  assert.ok(c.includes('\n\nFind us at 409 Broadway in Chicopee.\nWeekend hours: Saturday 6 a.m. to 1:30 p.m., Sunday 7 a.m. to 1 p.m.\n\n'));
  assert.ok(!/Monday|Friday/.test(c), 'weekday hours are not shown');
  assert.ok(!c.includes('copperlineeatery.com/specials'), 'no link to earlier weeks');
  assert.equal(reviewLinks(c), 1, 'exactly one review link');
  assert.ok(c.endsWith(`\n\n${HASHTAGS}`), 'the hashtags are the last line');
  assert.equal(HASHTAGS, '#copperline #breakfast #chicopee #massachusetts #westernmass');
  assert.equal((c.match(/#/g) || []).length, 5, 'exactly five hashtags');
  assert.ok(!DASHES.test(c));
  assert.ok(!/!/.test(c), 'no exclamation marks');
});
await test('caption without facts still reads cleanly (no empty lines of info)', () => {
  const c = buildCaption(board);
  assert.ok(!c.includes('undefined'));
  assert.ok(!c.includes('\n\n\n'));
});
await test('diner shorthand is spelled out as one list with a single "and"', () => {
  const item = (description, price = null) => formatItem({ name: 'X', description, price });
  assert.equal(item('w/ 2 eggs + toast'), 'X with 2 eggs and toast');
  assert.equal(item('w/ 2 eggs + home fries'), 'X with 2 eggs and home fries');
  assert.equal(formatItem({ name: 'Italian Sausage', description: 'w/ 2 eggs n toast n home fries, w/ onions + peppers', price: '$13.50' }),
    'Italian Sausage with onions and peppers, 2 eggs, toast and home fries, $13.50', 'topping first, then the sides');
  assert.equal(item('w/ mac and cheese + 2 eggs'), 'X with mac and cheese and 2 eggs', 'a written "and" is never split');
  assert.equal(item('w/ salsa, w/ sour cream'), 'X with salsa and sour cream', 'unclear groups keep the board order');
  assert.equal(item('Onion rings'), 'X (onion rings)', 'not a "with" note: kept as written');
  assert.equal(plainDesc('').text, '');
  assert.equal(longDate('2026-12-05'), 'Saturday, December 5');
});
await test('the date is the day the board went up, in Chicopee time', () => {
  assert.equal(wentUpDate({ updatedAt: '2026-12-05T13:05:00.550Z' }), 'December 5');
  assert.equal(wentUpDate({ updatedAt: '2026-12-06T02:00:00.000Z' }), 'December 5', '9 p.m. Saturday in Chicopee is Sunday in UTC');
  assert.equal(wentUpDate({}), null);
});
await test('hours: weekend line, short clock times', () => {
  assert.equal(weekendHours(FACTS.hours), 'Weekend hours: Saturday 6 a.m. to 1:30 p.m., Sunday 7 a.m. to 1 p.m.');
  assert.equal(weekendHours([{ dayOfWeek: ['Saturday', 'Sunday'], opens: '07:00', closes: '12:00' }]), 'Weekend hours: Saturday 7 a.m. to noon, Sunday 7 a.m. to noon');
  assert.equal(weekendHours(undefined), null);
});
await test('review link alternates by ISO week: odd = Yelp, even = Google', () => {
  const odd = { ...board, updatedAt: '2026-12-05T13:05:00.550Z' }; // 2026-W49
  const even = { ...board, updatedAt: '2026-11-14T11:13:15.654Z' }; // 2026-W46
  assert.equal(isoWeek('2026-12-05'), '2026-W49');
  const co = buildCaption(odd, { facts: FACTS });
  const ce = buildCaption(even, { facts: FACTS });
  assert.ok(co.includes(`\n\n${YELP_LINE}\n\n${HASHTAGS}`), co);
  assert.ok(ce.includes(`\n\n${GOOGLE_LINE}\n\n${HASHTAGS}`), ce);
  assert.equal(reviewLinks(co), 1);
  assert.equal(reviewLinks(ce), 1);
  assert.ok(!co.includes('google.com/local'));
  assert.ok(!ce.includes('yelp.com'));
});
await test('no Yelp link set: an odd week falls back to Google', () => {
  const odd = { ...board, updatedAt: '2026-12-05T13:05:00.550Z' };
  const c = buildCaption(odd, { facts: { ...FACTS, yelpUrl: null } });
  assert.ok(c.includes(GOOGLE_LINE));
  assert.equal(reviewLinks(c), 1);
});
await test('em and en dashes from the vision extraction are cleaned', () => {
  assert.equal(cleanText(`Hash ${EM} with eggs`), 'Hash, with eggs');
  assert.equal(cleanText(`  Toast${EN}  `), 'Toast');
  const c = buildCaption({ ...board, specials: [{ name: `Hash ${EM} House`, description: `eggs ${EN} toast`, price: '$9' }] }, { facts: FACTS });
  assert.ok(!DASHES.test(c));
});
await test('a very long board stays under the cap and keeps the link and hashtags', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ name: `Special number ${i} with a long name`, description: 'with two eggs and toast', price: '$10.00' }));
  const c = buildCaption({ ...board, specials: many }, { facts: FACTS });
  assert.ok(c.length <= CAPTION_MAX, `length ${c.length}`);
  assert.ok(c.includes('and more on the board'));
  assert.equal(reviewLinks(c), 1, 'the review link survives truncation');
  assert.ok(c.endsWith(HASHTAGS));
});
await test('loadFacts reads address and hours from src/data/restaurant.ts', async () => {
  const f = await loadFacts();
  assert.equal(f.street, '409 Broadway');
  assert.equal(f.town, 'Chicopee');
  assert.equal(weekendHours(f.hours), 'Weekend hours: Saturday 6 a.m. to 1:30 p.m., Sunday 7 a.m. to 1 p.m.');
  assert.equal(f.googleReviewUrl, 'https://search.google.com/local/writereview?placeid=ChIJ7Xi7Aobd5okRt_LLpQD5dbQ');
  assert.equal(f.yelpUrl, 'https://www.yelp.com/biz/the-copperline-eatery-chicopee-3');
});

// Week key and image
await test('ISO week keys', () => {
  assert.equal(isoWeek('2026-11-14'), '2026-W46');
  assert.equal(isoWeek('2026-11-15'), '2026-W46'); // Sunday, same week as Saturday
  assert.equal(isoWeek('2026-11-16'), '2026-W47'); // Monday starts a new week
  assert.equal(isoWeek('2026-01-01'), '2026-W01');
  assert.equal(isoWeek('2027-01-01'), '2026-W53');
});
await test('image is the whole board through the CDN as a 1080-wide JPEG; bad keys give none', () => {
  assert.equal(imageFor(board), 'https://copperlineeatery.com/.netlify/images?url=/specials-board/2026-11-14-522feff0-3a55-4a0c-94b0-31e2f0388c7e.jpg&w=1080&fm=jpg&q=85');
  assert.equal(imageFor({ board: { key: '../etc/passwd?x=1' } }), null);
  assert.equal(imageFor({}), null);
});

// Facebook only
await test('Facebook is the only platform; Instagram is never a target', () => {
  assert.deepEqual(ALL_PLATFORMS, ['facebook']);
  const p = plan({ data: board, now: NOW, facts: FACTS, platforms: ['facebook', 'instagram'] });
  assert.deepEqual(p.targets.map((t) => t.platform), ['facebook'], 'even a stray platform list cannot add Instagram');
});

// Idempotency
await test('nothing posted yet: Facebook, photo mode', () => {
  const p = plan({ data: board, now: NOW, facts: FACTS });
  assert.equal(p.action, 'post');
  assert.equal(p.week, '2026-W46');
  assert.deepEqual(p.targets.map((t) => `${t.platform}:${t.mode}:${t.tag}`), ['facebook:photo:social-posted/facebook/2026-W46']);
});
await test('tag present: skip, the week never posts twice', () => {
  const p = plan({ data: board, postedTags: new Set([tagName('facebook', '2026-W46')]), now: NOW });
  assert.equal(p.action, 'skip');
  assert.match(p.reason, /already posted for 2026-W46/);
});
await test('a same-week correction (Sunday republish) does not post again', () => {
  const sunday = { ...board, updatedAt: '2026-11-15T14:00:00.000Z' };
  assert.equal(plan({ data: sunday, postedTags: new Set([tagName('facebook', '2026-W46')]), now: new Date('2026-11-15T15:00:00Z') }).action, 'skip');
});
await test('a stale board is never posted', () => {
  const p = plan({ data: board, now: new Date('2026-11-22T15:00:00Z') });
  assert.equal(p.action, 'skip');
  assert.match(p.reason, /older than 6 days/);
  assert.equal(plan({ data: board, now: new Date('2026-11-20T23:00:00Z') }).action, 'post', 'still fine on Friday');
});
await test('text-only board: Facebook link post with a warning', () => {
  const p = plan({ data: { ...board, board: undefined }, now: NOW });
  assert.deepEqual(p.targets.map((t) => `${t.platform}:${t.mode}`), ['facebook:link']);
  assert.match(p.warnings[0], /no photo/);
});
await test('git ls-remote output parses to tag names', () => {
  const out = 'abc\trefs/tags/social-posted/facebook/2026-W46\nabc\trefs/tags/social-posted/facebook/2026-W46^{}\ndef\trefs/tags/social-posted/facebook/2026-W45\n';
  assert.deepEqual([...parseLsRemoteTags(out)].sort(), ['social-posted/facebook/2026-W45', 'social-posted/facebook/2026-W46']);
});

// Dry run (the default)
await test('dry run is the default: prints caption and image, no network, no git, exit 0', async () => {
  const { lines, log } = capture();
  const env = { META_PAGE_ID: 'x', META_PAGE_TOKEN: 'y' }; // credentials present, but no SOCIAL_POST_LIVE
  const code = await main(['--offline', `--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`], env, { fetch: noFetch, git: noGit, log, facts: FACTS });
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  assert.match(out, /mode DRY_RUN/);
  assert.match(out, /DRY_RUN: nothing posted/);
  assert.ok(out.includes('Roast Beef Hash with 2 eggs and toast, $12.25'));
  assert.ok(out.includes('&w=1080&fm=jpg'));
});
await test('dry run with SOCIAL_POST_LIVE set to anything but "true" posts nothing', async () => {
  for (const v of ['', 'false', 'TRUE', '1', 'yes']) {
    const { lines, log } = capture();
    const code = await main(['--offline', `--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`], { SOCIAL_POST_LIVE: v, META_PAGE_ID: 'x', META_PAGE_TOKEN: 'y' }, { fetch: noFetch, git: noGit, log, facts: FACTS });
    assert.equal(code, 0, `${v}: ${lines.join('\n')}`);
    assert.match(lines.join('\n'), /DRY_RUN: nothing posted/);
  }
});
await test('dry run skips a week already tagged', async () => {
  const { lines, log } = capture();
  const code = await main(['--offline', `--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`, '--posted-tags=social-posted/facebook/2026-W46'], {}, { fetch: noFetch, git: noGit, log, facts: FACTS });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /skip: already posted/);
});
await test('--offline refuses to post live', async () => {
  const { lines, log } = capture();
  const code = await main(['--offline', `--data=${fixtureFile(board)}`], { SOCIAL_POST_LIVE: 'true' }, { fetch: noFetch, git: noGit, log, facts: FACTS });
  assert.equal(code, 2);
  assert.match(lines.join('\n'), /cannot post/);
});
await test('--dry-run wins over SOCIAL_POST_LIVE=true', async () => {
  const { lines, log } = capture();
  const code = await main(['--offline', '--dry-run', `--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`], { SOCIAL_POST_LIVE: 'true' }, { fetch: noFetch, git: noGit, log, facts: FACTS });
  assert.equal(code, 0, lines.join('\n'));
  assert.match(lines.join('\n'), /DRY_RUN: nothing posted/);
});

// Live run against a mocked Graph API (no real network)
function mockMeta({ fbFails = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body ? String(init.body) : '' });
    const json = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body), headers: new Map() });
    if (url === 'https://copperlineeatery.com/specials') return { ok: true, status: 200, text: async () => `<img src="/specials-board/${board.board.key}">`, headers: new Map() };
    if (String(url).includes('/.netlify/images')) return { ok: true, status: 200, headers: new Map([['content-type', 'image/jpeg'], ['content-length', '268633']]) };
    if (String(url).endsWith('/PAGE1/photos')) return fbFails ? json(400, { error: { message: 'Invalid parameter', type: 'OAuthException', code: 100 } }) : json(200, { id: 'photo1', post_id: 'PAGE1_post1' });
    throw new Error(`unexpected call ${url}`);
  };
  return { fetch, calls };
}
const fakeGit = () => {
  const calls = [];
  return { calls, git: (args) => { calls.push(args.join(' ')); return ''; } };
};
const ENV_LIVE = { SOCIAL_POST_LIVE: 'true', META_PAGE_ID: 'PAGE1', META_PAGE_TOKEN: 'TOKEN-SECRET' };
const fast = { live: { tries: 1, waitMs: 0 } };

await test('live (mocked): one Facebook photo post, one tag pushed, no Instagram call', async () => {
  const { lines, log } = capture();
  const meta = mockMeta();
  const g = fakeGit();
  const code = await main([`--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`], ENV_LIVE, { fetch: meta.fetch, git: g.git, log, timing: fast, facts: FACTS });
  const out = lines.join('\n');
  assert.equal(code, 0, out);
  const posts = meta.calls.filter((c) => c.method === 'POST').map((c) => c.url.replace('https://graph.facebook.com/v27.0/', ''));
  assert.deepEqual(posts, ['PAGE1/photos']);
  assert.ok(meta.calls.every((c) => !/instagram|\/media/.test(c.url)), 'no Instagram endpoint is ever called');
  const photo = new URLSearchParams(meta.calls.find((c) => c.url.endsWith('/photos')).body);
  assert.equal(photo.get('url'), imageFor(board));
  assert.ok(photo.get('caption').endsWith(HASHTAGS));
  assert.deepEqual(g.calls.filter((c) => c.startsWith('push')), ['push origin refs/tags/social-posted/facebook/2026-W46']);
  assert.ok(!out.includes('TOKEN-SECRET'), 'the token is never printed');
  assert.ok(meta.calls.every((c) => !c.url.includes('TOKEN-SECRET')), 'the token is never in a URL');
});
await test('live (mocked): Facebook fails, no tag, one ::error:: line, exit 1', async () => {
  const { lines, log } = capture();
  const meta = mockMeta({ fbFails: true });
  const g = fakeGit();
  const code = await main([`--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`], ENV_LIVE, { fetch: meta.fetch, git: g.git, log, timing: fast, facts: FACTS });
  assert.equal(code, 1);
  assert.deepEqual(g.calls.filter((c) => c.startsWith('push')), []);
  const errors = lines.filter((l) => l.startsWith('::error::'));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /facebook: Graph POST PAGE1\/photos failed: HTTP 400 OAuthException code 100/);
});
await test('live without credentials fails loudly and posts nothing', async () => {
  const { lines, log } = capture();
  const meta = mockMeta();
  const code = await main([`--data=${fixtureFile(board)}`, `--now=${NOW.toISOString()}`], { SOCIAL_POST_LIVE: 'true' }, { fetch: meta.fetch, git: fakeGit().git, log, timing: fast, facts: FACTS });
  assert.equal(code, 1);
  assert.match(lines.join('\n'), /::error::SOCIAL_POST_LIVE is true but META_PAGE_ID and META_PAGE_TOKEN are not set/);
  assert.equal(meta.calls.filter((c) => c.method === 'POST').length, 0);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ', all green'}`);
