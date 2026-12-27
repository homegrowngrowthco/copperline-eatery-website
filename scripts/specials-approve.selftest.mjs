// Offline selftest for the approve link, the reminder and the YES reply (op #2004).
// Runs the real function handlers against in-memory stand-ins for Netlify Blobs,
// GitHub, Postmark and Claude: every request goes through the fetch stub below,
// and one to any other host throws. Nothing is sent, published or stored.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';

// A fixed clock (Saturday noon Eastern), so quiet hours do not depend on when this runs.
const NOON = Date.parse('2026-12-19T17:00:00Z');
mock.timers.enable({ apis: ['Date'], now: NOON });

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

// ---- stand-ins -------------------------------------------------------------

let blobs, staleEdge, live, commits, emails, failNextCommit, loseCommitAnswer, failReadsAfterCommit, mailFailure, claudeReply, etagSeq = 0;
function reset() {
  blobs = new Map(); // "/site:<store>/<key>" -> { body, etag, meta }
  staleEdge = null; // a snapshot the non-strong host serves, to imitate Blobs lag
  live = { sha: 's0', json: { updatedAt: new Date(Date.now() - 7 * DAY).toISOString(), specials: [{ name: 'Old Hash', description: null, price: null }] } };
  commits = [];
  emails = [];
  failNextCommit = false;
  loseCommitAnswer = false; // GitHub saves the commit but answers 500
  failReadsAfterCommit = 0; // and this many reads after it fail too
  mailFailure = null; // 'network' or an HTTP status
  claudeReply = null;
}
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function blobsFetch(url, method, headers, body) {
  const path = decodeURIComponent(url.pathname).replace(/^\/region:[^/]+/, '').replace(/^\/site-test/, '');
  const [, store, ...rest] = path.split('/');
  const key = rest.join('/');
  const id = `${store}/${key}`;
  const source = url.hostname === 'edge.test' && staleEdge ? staleEdge : blobs;
  if (method === 'GET' && !key) {
    const list = [...blobs.entries()].filter(([k]) => k.startsWith(`${store}/`)).map(([k, v]) => ({ key: k.slice(store.length + 1), etag: v.etag }));
    return jsonRes({ blobs: list, directories: [] });
  }
  if (method === 'GET') {
    const hit = source.get(id);
    return hit ? new Response(hit.body, { status: 200, headers: { etag: hit.etag } }) : new Response(null, { status: 404 });
  }
  if (method === 'PUT') {
    const now = blobs.get(id);
    if (headers.get('if-none-match') === '*' && now) return new Response(null, { status: 412 });
    if (headers.get('if-match') && headers.get('if-match') !== now?.etag) return new Response(null, { status: 412 });
    const etag = `"e${++etagSeq}"`;
    blobs.set(id, { body, etag });
    return new Response(null, { status: 200, headers: { etag } });
  }
  if (method === 'DELETE') {
    blobs.delete(id);
    return new Response(null, { status: 204 });
  }
  throw new Error(`blobs stub: ${method} ${path}`);
}

globalThis.fetch = async (input, init = {}) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  const method = (init.method || req?.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || req?.headers);
  const body = init.body ?? (req && method !== 'GET' ? await req.text() : undefined);
  if (url.hostname === 'edge.test' || url.hostname === 'strong.test') return blobsFetch(url, method, headers, body);
  if (url.hostname === 'api.github.com') {
    if (method === 'GET') {
      if (commits.length && failReadsAfterCommit > 0) {
        failReadsAfterCommit--;
        return jsonRes({ message: 'stub outage' }, 500);
      }
      return jsonRes({ type: 'file', sha: live.sha, content: Buffer.from(JSON.stringify(live.json)).toString('base64') });
    }
    if (failNextCommit) {
      failNextCommit = false;
      return jsonRes({ message: 'stub failure' }, 422);
    }
    const put = JSON.parse(body);
    if (put.sha !== live.sha) return jsonRes({ message: 'sha does not match' }, 409);
    live = { sha: `s${commits.length + 1}`, json: JSON.parse(Buffer.from(put.content, 'base64').toString('utf8')) };
    commits.push({ ...live.json, message: put.message });
    if (loseCommitAnswer) {
      loseCommitAnswer = false;
      return jsonRes({ message: 'stub: saved, answer lost' }, 500);
    }
    return jsonRes({ content: {}, commit: {} });
  }
  if (url.hostname === 'api.postmarkapp.com') {
    emails.push(JSON.parse(body));
    if (mailFailure === 'network') throw new TypeError('stub: connection lost');
    if (mailFailure) return jsonRes({ ErrorCode: 300, Message: 'stub refusal' }, mailFailure);
    return jsonRes({ ErrorCode: 0, Message: 'OK', MessageID: 'm', To: '', SubmittedAt: '' });
  }
  if (url.hostname === 'api.anthropic.com' && claudeReply) {
    return jsonRes({ id: 'x', type: 'message', role: 'assistant', model: 'm', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(claudeReply) }] });
  }
  throw new Error(`selftest refused a real request: ${method} ${url.hostname}`);
};

globalThis.netlifyBlobsContext = Buffer.from(
  JSON.stringify({ edgeURL: 'https://edge.test', uncachedEdgeURL: 'https://strong.test', siteID: 'site-test', token: 'x', deployID: 'd1', primaryRegion: 'us-east-2' }),
).toString('base64');
Object.assign(process.env, {
  POSTMARK_SERVER_TOKEN: 'selftest-token',
  SPECIALS_FROM_ADDRESS: 'bot@example.com',
  REVIEWER_EMAILS: 'one@example.com, two@example.com',
  ALLOWED_SENDER_EMAILS: '',
  POSTMARK_WEBHOOK_USER: 'u',
  POSTMARK_WEBHOOK_PASS: 'p',
  GITHUB_TOKEN: 'x',
  GITHUB_REPO: 'owner/repo',
  GITHUB_BRANCH: 'master',
  ANTHROPIC_API_KEY: 'x',
});

// ---- the real functions ----------------------------------------------------

const outDir = mkdtempSync(join(tmpdir(), 'specials-approve-'));
async function load(name) {
  const outfile = join(outDir, `${name.replace('/', '-')}.mjs`);
  await build({
    entryPoints: [`netlify/functions/${name}.ts`],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    logLevel: 'error',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  return import(pathToFileURL(outfile).href);
}
const lib = await load('lib/approve');
const approveFn = await load('specials-approve');
const inboundFn = await load('inbound-email');
const submitFn = await load('submit-specials');
const reminderFn = await load('specials-reminder');

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) pass++;
  else fail++;
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` (got ${JSON.stringify(detail)})`}\n`);
}
// The handlers log as they run; keep the test output readable.
console.log = console.warn = console.error = () => {};

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const pendingId = (id) => `site:pending-specials/${id}`;
const isPending = (id) => blobs.has(pendingId(id));
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function addPending(batchId, ageMs, over = {}) {
  const batch = {
    batchId,
    specials: [
      { name: 'Asparagus <Benedict>', description: 'With home fries', price: '14.00' },
      { name: 'Fresh Fruit Cup', description: null, price: null },
    ],
    originalSender: 'web-form',
    originalMessageId: '',
    createdAt: new Date(Date.now() - ageMs).toISOString(),
    image: { content: PIXEL, contentType: 'image/png', name: 'board.png' },
    reviewerMode: true,
    submissionSource: 'web',
    confidence: 85,
    credit: { name: 'Sam', from: 'Chicopee' },
    ...over,
  };
  blobs.set(pendingId(batchId), { body: JSON.stringify(batch), etag: `"p${++etagSeq}"` });
  return batch;
}
const AT = 'https://copperlineeatery.com/specials-approve';
async function get(token, method = 'GET') {
  const res = await approveFn.default(new Request(`${AT}?t=${token}`, { method }), {});
  return { status: res.status, text: await res.text(), headers: res.headers };
}
async function post(token) {
  const res = await approveFn.default(new Request(AT, { method: 'POST', body: new URLSearchParams({ t: token }) }), {});
  return { status: res.status, text: await res.text() };
}
async function reply(batchId, text, host = 'copperlineeatery.com') {
  const res = await inboundFn.default(
    new Request('https://x.test/', {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` },
      body: JSON.stringify({
        From: 'one@example.com',
        FromFull: { Email: 'one@example.com', Name: '' },
        Subject: 'Re: Specials',
        MessageID: 'abc',
        TextBody: text,
        Headers: [{ Name: 'In-Reply-To', Value: `<batch-${batchId}@${host}>` }],
      }),
    }),
    {},
  );
  return res.status;
}
const GONE = 'That batch has already been published, discarded, or expired. If you need to update specials again, send a fresh photo or use the specials form.';

// ---- the link --------------------------------------------------------------

reset();
let batch = addPending(A, 3 * HOUR);
let token = lib.createApproveToken(A, batch.createdAt);

let r = await get(token);
check('GET shows the confirm page', r.status === 200 && r.text.includes('Publish this specials board?') && r.text.includes('method="post"'), r.status);
check('GET escapes board text', r.text.includes('Asparagus &lt;Benedict&gt;<i>$14.00</i>') && !r.text.includes('<Benedict>'));
check('GET publishes nothing (a scanner opening the link)', commits.length === 0 && isPending(A));
r = await get(token, 'HEAD');
check('HEAD publishes nothing', r.status === 200 && commits.length === 0 && isPending(A));
r = await get(token);
check('the page is private: no cache, no referrer, no index, no framing',
  r.headers.get('cache-control') === 'no-store' && r.headers.get('referrer-policy') === 'no-referrer' &&
  r.headers.get('x-robots-tag').includes('noindex') && r.headers.get('x-frame-options') === 'DENY');
const csp = r.headers.get('content-security-policy');
check('the page runs no script and loads only from the site', !/<script/i.test(r.text) && csp.includes("default-src 'none'") && csp.includes("img-src 'self'; font-src 'self'") && !csp.includes('script-src') && !/(src|href)="?(https?:)?\/\//.test(r.text));
check('the page says the board also goes to Facebook', r.text.includes("posts the board to the restaurant's Facebook page"));

check('the page says when the photo was sent and what goes up',
  /<p>Photo sent \w+, \w+ \d+ at /.test(r.text) && r.text.includes('puts the photo and this list on the public specials page') &&
  r.text.includes('"Thank you, Sam from Chicopee, for helping keep our specials board updated!"'));

// The photo, for a valid token only.
const photoAt = async (t, view = '1') => approveFn.default(new Request(`${AT}?t=${t}&photo=${view}`), {});
check('the photo links to a bigger one and says so', r.text.includes(`<a href="/specials-approve?t=${token}&amp;photo=big">`) && r.text.includes('Tap the photo to make it bigger.'));
let big = await photoAt(token, 'big');
let bigText = await big.text();
check('the bigger photo is private, runs no script and publishes nothing',
  big.status === 200 && big.headers.get('cache-control') === 'no-store' && big.headers.get('referrer-policy') === 'no-referrer' &&
  big.headers.get('content-security-policy').includes("default-src 'none'") && !/<script|<form/i.test(bigText) &&
  bigText.includes(`src="/specials-approve?t=${token}&amp;photo=1"`) && commits.length === 0 && isPending(A), big.status);
check('the way back sits in its own bar above the bigger photo', /<header><a [^>]+>Back to the list<\/a><\/header>\s*<main><img /.test(bigText) && !bigText.includes('position:fixed'));
big = await photoAt(`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`, 'big');
bigText = await big.text();
check('no bigger photo without a valid token', big.status === 403 && !bigText.includes('photo=1') && big.headers.get('cache-control') === 'no-store', big.status);
big = await photoAt(lib.createApproveToken(A, new Date(Date.now() - 8 * DAY).toISOString()), 'big');
check('no bigger photo once the link has expired', big.status === 410 && !(await big.text()).includes('photo=1'), big.status);
check('the page shows the photo from the site itself', r.text.includes(`<img src="/specials-approve?t=${token}&amp;photo=1"`));
let ph = await photoAt(token);
check('the photo address serves the photo, uncached', ph.status === 200 && ph.headers.get('content-type') === 'image/png' && ph.headers.get('cache-control') === 'no-store' && Buffer.from(await ph.arrayBuffer()).toString('base64') === PIXEL);
ph = await photoAt(`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`);
check('no photo without a valid token', ph.status === 403 && ph.headers.get('content-type').startsWith('text/html'), ph.status);
addPending(B, 3 * HOUR, { image: { content: PIXEL, contentType: 'text/html', name: 'x' } });
const odd = lib.createApproveToken(B, new Date(Date.now() - 3 * HOUR).toISOString());
ph = await photoAt(odd);
r = await get(odd);
check('a stored file that is not an image is never served', ph.status === 404 && !r.text.includes('photo=1') && r.text.includes('This list came in without a photo we can show') && r.text.includes('Publish this list</button>') && /<p>List sent /.test(r.text) && r.text.includes('This line goes up with the list:'), ph.status);
const queryPost = await approveFn.default(new Request(`${AT}?t=${token}`, { method: 'POST' }), {});
check('a POST with the token only in the address publishes nothing', queryPost.status === 403 && commits.length === 0);

r = await post(token);
check('POST with a valid token publishes', r.status === 200 && r.text.includes('<h1>The board is published</h1>') && r.text.includes('The Facebook page gets one board a week.') && commits.length === 1, r.status);
const linkCommit = commits[0];
check('the published board carries the list, photo, credit and submit date',
  linkCommit.specials.length === 2 && linkCommit.board?.key.endsWith(`${A}.png`) && linkCommit.credit?.name === 'Sam' &&
  linkCommit.source === 'customer' && linkCommit.updatedAt === batch.createdAt, linkCommit);
check('the old board went to the archive', linkCommit.history?.[0]?.specials[0].name === 'Old Hash');
check('the waiting copy and its photo address are gone', !isPending(A) && (await photoAt(token)).status === 404 && (await photoAt(token, 'big')).status === 404);
r = await post(token);
check('a second click does nothing and says so', r.status === 200 && r.text.includes('already published') && commits.length === 1);
r = await get(token);
check('opening the link again says already published', r.text.includes('already published') && !r.text.includes('<form'));
await reply(A, 'YES');
check('a YES reply after a click does nothing and says so', commits.length === 1 && emails.at(-1)?.TextBody === GONE, emails.at(-1)?.TextBody);

// Two at once.
reset();
batch = addPending(A, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
const both = await Promise.all([post(token), post(token)]);
check('two clicks at once publish once', commits.length === 1 && both.filter((x) => x.text.includes('<h1>The board is published</h1>')).length === 1, both.map((x) => x.status));
reset();
batch = addPending(A, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
await Promise.all([post(token), reply(A, 'YES')]);
check('a click and a reply at once publish once', commits.length === 1, commits.length);

// Blobs lag: the cached host still serves the board after it was published.
reset();
batch = addPending(A, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
staleEdge = new Map(blobs);
await post(token);
await reply(A, 'YES');
r = await post(token);
check('a lagging Blobs read does not publish twice', commits.length === 1 && r.text.includes('already published'));

// A failed publish can be tried again.
reset();
batch = addPending(A, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
failNextCommit = true;
r = await post(token);
check('a failed publish says so and keeps the board', r.status === 502 && commits.length === 0 && isPending(A), r.status);
r = await post(token);
check('the next click then publishes', r.status === 200 && commits.length === 1);

// A run that died part way.
reset();
batch = addPending(A, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
const claimAt = (ms) => blobs.set(`site:specials-publish-claims/${A}`, { body: JSON.stringify({ state: 'publishing', at: new Date(Date.now() - ms).toISOString() }), etag: '"c1"' });
claimAt(60 * 1000);
r = await post(token);
check('a publish in progress blocks a second one', r.status === 409 && commits.length === 0 && r.text.includes('5 minutes'), r.status);
await reply(A, 'YES');
check('a YES reply meanwhile is told to wait and try again, not that it is published',
  emails.at(-1).TextBody === 'This board is being published right now. If it is not on the website in 5 minutes, reply YES again.' && commits.length === 0 && isPending(A), emails.at(-1).TextBody);
claimAt(10 * 60 * 1000);
r = await post(token);
check('a publish that died 10 minutes ago does not block', r.status === 200 && commits.length === 1, r.status);

reset();
addPending(A, 3 * HOUR);
claimAt(10 * 60 * 1000);
await reply(A, 'YES');
check('the YES reply 5 minutes later publishes', commits.length === 1 && emails.at(-1).TextBody.startsWith('Published 2 specials.'));

// GitHub saved the commit but its answer was lost.
reset();
batch = addPending(A, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
loseCommitAnswer = true;
r = await post(token);
check('a commit whose answer was lost still reads as published', r.status === 200 && r.text.includes('The board is published') && commits.length === 1 && !isPending(A), r.status);

for (const [how, again] of [['opening the link', () => get(token)], ['pressing again', () => post(token)]]) {
  reset();
  batch = addPending(A, 3 * HOUR);
  token = lib.createApproveToken(A, batch.createdAt);
  loseCommitAnswer = true;
  failReadsAfterCommit = 1;
  r = await post(token);
  const first = r.status;
  r = await again();
  check(`commit saved, GitHub then down: ${how} says already published, no second commit`,
    first === 502 && r.status === 200 && r.text.includes('already published') && commits.length === 1, [first, r.status, commits.length]);
}
await reply(A, 'YES');
check('a YES reply then makes no second commit and no duplicate archive entry',
  commits.length === 1 && live.json.updatedAt === batch.createdAt && live.json.history.length === 1 && emails.at(-1).TextBody === GONE && !isPending(A), commits.length);

// Same, but the reviewer then corrects the list: same submit time, another list.
reset();
batch = addPending(A, 3 * HOUR);
live.json = { updatedAt: batch.createdAt, specials: batch.specials, board: { key: `2026-12-19-${A}.png`, contentType: 'image/png' } };
addPending(B, 3 * HOUR, { specials: [{ name: 'Fresh Fruit Cup', description: null, price: '$5' }] });
r = await post(lib.createApproveToken(B, batch.createdAt));
check('a corrected list with the same submit time still publishes', r.status === 200 && commits.length === 1 && commits[0].specials.length === 1, r.status);

// ---- tokens that must not publish ------------------------------------------

reset();
batch = addPending(A, 8 * DAY);
token = lib.createApproveToken(A, batch.createdAt);
r = await post(token);
check('an expired token does not publish', r.status === 410 && commits.length === 0 && r.text.includes('expired') && r.text.includes('href="/submit-specials"') && !/mailto:|\w@\w/.test(r.text), r.status);
const [id, exp, sig] = token.split('.');
r = await post(`${id}.${Number(exp) + 30 * 86400}.${sig}`);
check('a token with its expiry pushed out does not publish', r.status === 403 && commits.length === 0, r.status);

reset();
batch = addPending(A, 3 * HOUR);
const other = addPending(B, 3 * HOUR);
token = lib.createApproveToken(A, batch.createdAt);
const p = token.split('.');
const flipped = (p[2][0] === 'A' ? 'B' : 'A') + p[2].slice(1);
let refused = 0;
const bad = [`${p[0]}.${p[1]}.${flipped}`, `${B}.${p[1]}.${p[2]}`, `${p[0]}.${p[1]}`, `${p[0]}.${p[1]}.`, '', 'x', `${token}A`, `${token}\n`];
for (const t of bad) if ((await post(t)).status === 403) refused++;
check(`tampered, swapped-board and malformed tokens are refused (${bad.length})`, refused === bad.length && commits.length === 0, refused);
process.env.POSTMARK_SERVER_TOKEN = 'another-token';
r = await post(token);
check('a token signed with another secret is refused', r.status === 403 && commits.length === 0, r.status);
delete process.env.POSTMARK_SERVER_TOKEN;
r = await post(token);
check('with no secret set nothing verifies and no link is made', r.status === 403 && lib.approveUrl(A, batch.createdAt) === null);
process.env.POSTMARK_SERVER_TOKEN = 'selftest-token';
await post(token);
check("board A's link publishes A and leaves B waiting", commits.length === 1 && commits[0].updatedAt === batch.createdAt && isPending(B) && !!other);

// Last week's link after this week's board is up.
reset();
batch = addPending(A, 6 * DAY);
live.json.updatedAt = new Date(Date.now() - HOUR).toISOString();
r = await post(lib.createApproveToken(A, batch.createdAt));
check("last week's link does not replace a newer board", r.status === 409 && r.text.includes('This link is for an older board, so nothing was changed.') && commits.length === 0 && isPending(A), r.status);

// ---- the YES reply ---------------------------------------------------------

reset();
batch = addPending(A, 3 * HOUR);
const status = await reply(A, 'YES\nSent from my iPhone');
const { message: linkMsg, history: h1, board: b1, ...linkRest } = linkCommit;
const { message: replyMsg, history: h2, board: b2, ...replyRest } = commits[0] || {};
check('a YES reply still publishes', status === 200 && commits.length === 1 && !isPending(A));
check('its confirmation email is word for word the old one', emails.at(-1).TextBody === 'Published 2 specials. The site will rebuild and go live in about 30 seconds.', emails.at(-1).TextBody);
check('reply and link publish the same thing',
  replyMsg === linkMsg && b1.key === b2.key && b1.width === b2.width && h1.length === h2.length &&
  JSON.stringify({ ...linkRest, updatedAt: 0 }) === JSON.stringify({ ...replyRest, updatedAt: 0 }) && replyRest.updatedAt === batch.createdAt);
r = await post(lib.createApproveToken(A, batch.createdAt));
check('a click after a YES reply does nothing and says so', commits.length === 1 && r.text.includes('already published'));

reset();
batch = addPending(A, 6 * DAY);
live.json.updatedAt = new Date(Date.now() - HOUR).toISOString();
await reply(A, 'yes please');
check('a YES reply to an older board still publishes it, dated now (unchanged)', commits.length === 1 && commits[0].updatedAt > batch.createdAt);

reset();
batch = addPending(A, 3 * HOUR);
await reply(A, 'NO');
check('a NO reply discards', commits.length === 0 && !isPending(A) && emails.at(-1).TextBody.includes('discarding those specials'));
r = await post(lib.createApproveToken(A, batch.createdAt));
check('a click after a NO does not publish', r.status === 410 && commits.length === 0, r.status);
check('it says which board is up and where to send a new photo', r.text.includes('The website now shows the board from Saturday, December 12.') && r.text.includes('href="/submit-specials"') && !r.text.includes('mailto:'));
live.json.specials = [];
r = await get(lib.createApproveToken(A, batch.createdAt));
check('with no board up it sends them to the specials page to look', r.status === 410 && r.text.includes('Look at the specials page to see which board is up now.'));

reset();
batch = addPending(A, 3 * HOUR);
claudeReply = { specials: [{ name: 'Fresh Fruit Cup', description: null, price: '$5' }] };
await reply(A, 'remove item 1, item 2 is $5');
const newId = [...blobs.keys()].find((k) => k.startsWith('site:pending-specials/'))?.split('/')[1];
const newLink = emails.at(-1).TextBody.match(/https:\/\/copperlineeatery\.com\/specials-approve\?t=(\S+)/)?.[1];
check('a correction makes a new board with its own link', !!newLink && newId !== A && newLink.startsWith(newId));
r = await post(lib.createApproveToken(A, batch.createdAt));
check("the first email's link is dead after a correction", r.status === 410 && commits.length === 0, r.status);
r = await post(newLink);
check("the corrected email's link publishes the corrected list", commits.length === 1 && commits[0].specials.length === 1 && commits[0].specials[0].price === '$5');

// ---- the review emails -----------------------------------------------------

reset();
claudeReply = { confidence: 85, specials: [{ name: 'Soup', description: null, price: '$5' }] };
const form = new FormData();
form.set('photo', new File([Buffer.from(PIXEL, 'base64')], 'board.png', { type: 'image/png' }));
const sub = await submitFn.default(new Request('https://x.test/', { method: 'POST', body: form }), { ip: '127.0.0.1' });
const review = emails[0];
const link = review?.TextBody.match(/https:\/\/copperlineeatery\.com\/specials-approve\?t=(\S+)/)?.[1];
check('the web form review email carries a link', sub.status === 200 && !!link);
check('its HTML has one labelled link and no bare address', review.HtmlBody.split('/specials-approve').length === 2 && review.HtmlBody.includes('>Review and publish this board</a>'));
check('link tracking is off and the reply steps are still there', review.TrackLinks === 'None' && review.TextBody.includes('Reply YES to publish on the website.') && review.Headers[0].Value.startsWith('<batch-'));
r = await post(link);
check('that link publishes that board', commits.length === 1 && commits[0].specials[0].name === 'Soup', r.status);

reset();
await inboundFn.default(
  new Request('https://x.test/', {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` },
    body: JSON.stringify({ From: 'someone@example.com', MessageID: 'abc', Attachments: [{ Name: 'b.png', ContentType: 'image/png', ContentLength: 70, Content: PIXEL }], Headers: [] }),
  }),
  {},
);
check('no Claude stub: an emailed photo fails without publishing', commits.length === 0 && emails.length === 0);
claudeReply = { confidence: 85, specials: [{ name: 'Soup', description: null, price: '$5' }] };
await inboundFn.default(
  new Request('https://x.test/', {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from('u:p').toString('base64')}` },
    body: JSON.stringify({ From: 'someone@example.com', MessageID: 'abc', Attachments: [{ Name: 'b.png', ContentType: 'image/png', ContentLength: 70, Content: PIXEL }], Headers: [] }),
  }),
  {},
);
check('the review email for an emailed photo carries a link', emails.length === 1 && /specials-approve\?t=/.test(emails[0].TextBody) && emails[0].TrackLinks === 'None' && commits.length === 0);

// ---- the reminder ----------------------------------------------------------

reset();
addPending(A, HOUR);
await reminderFn.default();
check('no reminder in the first 2 hours', emails.length === 0);
reset();
batch = addPending(A, 3 * HOUR);
await reminderFn.default();
await reminderFn.default();
check('one reminder, once, to the reviewers', emails.length === 1 && emails[0].To === 'one@example.com, two@example.com', emails.length);
check('it has the link and publishes nothing', emails[0].TextBody.includes(lib.createApproveToken(A, batch.createdAt)) && commits.length === 0 && isPending(A));
check('it promises no more than it does', emails[0].TextBody.includes('You will not get another reminder for this list.') && !emails[0].TextBody.includes('only reminder'));
check('it has its own Message-ID', emails[0].Headers[0].Value === `<batch-${A}@reminder.copperlineeatery.com>`);
await reply(A, 'YES', 'reminder.copperlineeatery.com');
check('a YES reply to the reminder publishes', commits.length === 1);
reset();
await reminderFn.default();
check('nothing waiting: no reminder', emails.length === 0);
addPending(A, 3 * DAY);
await reminderFn.default();
check('no reminder after 48 hours', emails.length === 0);
reset();
addPending(A, 3 * HOUR);
live.json.updatedAt = new Date(Date.now() - HOUR).toISOString();
await reminderFn.default();
check('a newer board is up: no reminder', emails.length === 0);
reset();
addPending(A, 5 * HOUR, { emailedAt: new Date().toISOString() });
await reminderFn.default();
check('a list corrected just now: no reminder yet', emails.length === 0);

reset();
addPending(A, 3 * HOUR);
addPending(B, HOUR / 2);
await reminderFn.default();
check('a photo sent 30 minutes ago does not hide a 3-hour-old board', emails.length === 1 && emails[0].Headers[0].Value.includes(A), emails.length);
reset();
addPending(A, 6 * HOUR);
addPending(B, 3 * HOUR);
await reminderFn.default();
await reminderFn.default();
check('of two overdue boards only the newest is reminded', emails.length === 1 && emails[0].Headers[0].Value.includes(B), emails.length);

for (const [how, failure, sends] of [['the connection drops', 'network', 1], ['Postmark answers 500', 500, 1], ['Postmark refuses it (422)', 422, 2]]) {
  reset();
  addPending(A, 3 * HOUR);
  mailFailure = failure;
  await reminderFn.default();
  mailFailure = null;
  await reminderFn.default();
  check(`${how}: ${sends === 1 ? 'the reminder is not sent again' : 'the next run tries again'}`, emails.length === sends, emails.length);
}

for (const [when, iso, sends] of [
  ['8:59 pm winter', '2026-12-20T01:59:00Z', 1],
  ['9:00 pm winter', '2026-12-20T02:00:00Z', 0],
  ['midnight winter', '2026-12-20T05:00:00Z', 0],
  ['7:59 am winter', '2026-12-20T12:59:00Z', 0],
  ['8:00 am winter', '2026-12-20T13:00:00Z', 1],
  ['7:59 am summer', '2026-07-18T11:59:00Z', 0],
  ['8:00 am summer', '2026-07-18T12:00:00Z', 1],
]) {
  mock.timers.setTime(Date.parse(iso));
  reset();
  addPending(A, 5 * HOUR);
  await reminderFn.default();
  check(`quiet hours: ${when} Eastern ${sends ? 'sends' : 'waits'}`, emails.length === sends, emails.length);
}

process.stdout.write(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
