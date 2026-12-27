import { getStore } from '@netlify/blobs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PENDING_STORE,
  PENDING_TTL_MS,
  commitSpecialsToRepo,
  readLiveBoard,
  storeBoardPhoto,
  type Credit,
  type Special,
  type SpecialsFile,
} from './specials';

// The one publish step for a waiting board, shared by the YES reply
// (inbound-email.ts) and the approve link (specials-approve.ts), plus the signed
// link itself (op #2004: a YES reply sent on 2026-12-12 never reached the inbound
// mail service, so the board needs a second way through that does not use email).

export interface PendingImage {
  content: string; // base64
  contentType: string;
  name: string;
}

export interface PendingBatch {
  batchId: string;
  specials: Special[];
  originalSender: string;
  originalMessageId: string;
  createdAt: string;
  image?: PendingImage;
  reviewerMode?: boolean;   // true = confirmation went to reviewers, not back to submitter
  submittedBy?: string;     // original public submitter's address (reviewer-mode email path)
  submissionSource?: 'email' | 'web';
  confidence?: number;
  credit?: Credit | null;
  emailedAt?: string;       // set on a corrected batch: when its own review email went out
}

const SITE_URL = 'https://copperlineeatery.com';
const APPROVE_PATH = '/specials-approve';

// ---- signed link -----------------------------------------------------------

// The signing key is derived from the Postmark server token, which every review
// email already needs, so no new secret exists. The label keeps this key apart
// from the token's other use. Replacing the Postmark token voids open links.
function signingKey(): Buffer | null {
  const secret = process.env.POSTMARK_SERVER_TOKEN;
  if (!secret) return null;
  return createHmac('sha256', secret).update('copperline/specials-approve-link/v1').digest();
}

function sign(payload: string, key: Buffer): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

// Token = <batch id>.<expiry, unix seconds>.<signature over both>. The batch id
// is one board: a corrected list is a new batch, so an older email's link can
// never publish a list its reader did not see. It expires with the board itself.
export function createApproveToken(batchId: string, createdAt: string): string | null {
  const key = signingKey();
  const created = new Date(createdAt).getTime();
  if (!key || Number.isNaN(created)) return null;
  const payload = `${batchId}.${Math.floor((created + PENDING_TTL_MS) / 1000)}`;
  return `${payload}.${sign(payload, key)}`;
}

export type TokenCheck = { ok: true; batchId: string } | { ok: false; reason: 'invalid' | 'expired' };

export function verifyApproveToken(token: string, now: number = Date.now()): TokenCheck {
  const key = signingKey();
  const m = /^([a-f0-9-]{36})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!key || !m) return { ok: false, reason: 'invalid' };
  const given = Buffer.from(m[3]);
  const expected = Buffer.from(sign(`${m[1]}.${m[2]}`, key));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'invalid' };
  if (now >= Number(m[2]) * 1000) return { ok: false, reason: 'expired' };
  return { ok: true, batchId: m[1] };
}

export function approveUrl(batchId: string, createdAt: string): string | null {
  const token = createApproveToken(batchId, createdAt);
  return token ? `${SITE_URL}${APPROVE_PATH}?t=${token}` : null;
}

// Lines for a review email's text body; none when no link can be signed.
export function approveLines(url: string | null): string[] {
  return url
    ? ['', 'Or publish without a reply: open this link and press Publish (it works for 7 days after the board is sent in):', url]
    : [];
}

// Turns the bare link in an already escaped HTML body into a labelled one. The
// URL holds no character that HTML escaping changes.
export function linkifyApproveUrl(html: string, url: string | null): string {
  if (!url) return html;
  return html.replace(url, () => `<a href="${url}" style="font-weight:bold;">Review and publish this board</a>`);
}

// ---- waiting boards --------------------------------------------------------

// Blobs reads can lag a write by up to a minute, long enough to see a board that
// was just published or discarded. Ask for a strong read, and fall back to the
// default read where the runtime does not offer one.
async function readJson<T>(storeName: string, key: string): Promise<{ data: T; etag?: string } | null> {
  const store = getStore(storeName);
  let result;
  try {
    result = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  } catch (e) {
    console.warn('Strong Blobs read failed, using the default read:', (e as Error).message);
    result = await store.getWithMetadata(key, { type: 'json' });
  }
  return result ? { data: result.data as T, etag: result.etag } : null;
}

export async function getPendingBatch(batchId: string): Promise<PendingBatch | null> {
  return (await readJson<PendingBatch>(PENDING_STORE, batchId))?.data ?? null;
}

// Is this very board on the site? The published photo's key carries the batch id.
// Failing that, the same submit time and the same list. The time alone is not
// enough: a corrected list keeps the time of the board it replaces.
export function isLiveBoard(live: SpecialsFile | undefined, pending: PendingBatch): boolean {
  if (!live) return false;
  if (live.board?.key.includes(pending.batchId)) return true;
  return (
    new Date(live.updatedAt).getTime() === new Date(pending.createdAt).getTime() &&
    JSON.stringify(live.specials) === JSON.stringify(pending.specials)
  );
}

// ---- publish once ----------------------------------------------------------

// One small record per published board, kept apart from the waiting boards (whose
// purge deletes anything it does not recognise). It stops two YESes that land
// together (a double click, or a click and a reply) from publishing twice.
const PUBLISH_CLAIM_STORE = 'specials-publish-claims';
// A claim this old with no result belongs to a run that died; the next YES may take it.
const CLAIM_STALE_MS = 5 * 60 * 1000;

interface PublishClaim {
  state: 'publishing' | 'published';
  at: string;
}

export async function wasPublished(batchId: string): Promise<boolean> {
  return (await readJson<PublishClaim>(PUBLISH_CLAIM_STORE, batchId))?.data.state === 'published';
}

async function claimPublish(batchId: string): Promise<'claimed' | 'published' | 'busy'> {
  const store = getStore(PUBLISH_CLAIM_STORE);
  const claim: PublishClaim = { state: 'publishing', at: new Date().toISOString() };
  if ((await store.setJSON(batchId, claim, { onlyIfNew: true })).modified) return 'claimed';
  const existing = await readJson<PublishClaim>(PUBLISH_CLAIM_STORE, batchId);
  if (existing?.data.state === 'published') return 'published';
  if (existing?.etag && Date.now() - new Date(existing.data.at).getTime() > CLAIM_STALE_MS) {
    if ((await store.setJSON(batchId, claim, { onlyIfMatch: existing.etag })).modified) return 'claimed';
  }
  return 'busy';
}

// Photo, commit, then drop the waiting board. 'published' = this call did it;
// 'already' = it is on the site; 'busy' = another run holds the claim, or died
// holding it less than 5 minutes ago, so the board may not be up yet.
// A failure frees the claim and throws, so the same board can be approved again,
// unless GitHub saved the commit and only its answer was lost.
export async function publishPendingBatch(pending: PendingBatch): Promise<'published' | 'already' | 'busy'> {
  const { batchId } = pending;
  const claims = getStore(PUBLISH_CLAIM_STORE);
  const claim = await claimPublish(batchId);
  if (claim !== 'claimed') return claim === 'published' ? 'already' : 'busy';

  // An earlier run may have committed this board and then died or lost the answer.
  // Committing it again would re-date it and archive it twice.
  let result: 'published' | 'already' = 'published';
  try {
    if (isLiveBoard(await readLiveBoard(), pending)) result = 'already';
    else await commitBoard(pending);
  } catch (e) {
    const landed = await readLiveBoard().then((live) => isLiveBoard(live, pending)).catch(() => false);
    if (!landed) {
      await claims.delete(batchId).catch((err) => console.error('Could not free the publish claim:', err));
      throw e;
    }
    console.warn('The commit call failed but the board is live:', e);
  }

  // The board is live from here on, so a clean-up failure must not read as a failed publish.
  const done: PublishClaim = { state: 'published', at: new Date().toISOString() };
  await claims.setJSON(batchId, done).catch((e) => console.error('Could not record the publish:', e));
  await getStore(PENDING_STORE)
    .delete(batchId)
    .catch((e) => console.error('Could not remove the published batch:', e));
  return result;
}

async function commitBoard(pending: PendingBatch): Promise<void> {
  const { batchId } = pending;
  const board = pending.image
    ? await storeBoardPhoto({ batchId, content: pending.image.content, contentType: pending.image.contentType })
    : undefined;
  await commitSpecialsToRepo({
    specials: pending.specials,
    board,
    credit: pending.credit ?? null,
    source: pending.reviewerMode ? 'customer' : 'staff',
    submittedAt: pending.createdAt,
  });
}
