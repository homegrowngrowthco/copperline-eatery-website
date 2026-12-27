import type { Context } from '@netlify/functions';
import { getStore } from '@netlify/blobs';
import Anthropic from '@anthropic-ai/sdk';
import { ServerClient, Models } from 'postmark';
import { timingSafeEqual } from 'node:crypto';
import {
  extractSpecialsFromImage,
  parseCorrectionResult,
  formatCredit,
  storeBoardPhoto,
  commitSpecialsToRepo,
  ALLOWED_IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  PENDING_STORE,
  PENDING_TTL_MS,
  type Special,
  type Credit,
} from './lib/specials';
import {
  approveLines,
  approveUrl,
  getPendingBatch,
  linkifyApproveUrl,
  publishPendingBatch,
  type PendingBatch,
  type PendingImage,
} from './lib/approve';

const TEXT_MODEL = 'claude-haiku-4-5-20251001';
const REPLY_TO_ADDRESS = 'specials-bot@parse.copperlineeatery.com';

// Auto-publish trusted-sender photos that score at or above this confidence threshold.
// Set AUTO_PUBLISH_THRESHOLD env var to override (0 = always manual, 100 = always manual).
const AUTO_PUBLISH_THRESHOLD = parseInt(process.env.AUTO_PUBLISH_THRESHOLD || '85', 10);

const RATE_STORE = 'inbound-ratelimit';
const MAX_PUBLIC_PER_HOUR = 20;
const ONE_HOUR_MS = 60 * 60 * 1000;

function getReviewerEmails(): string[] {
  return (process.env.REVIEWER_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const YES_PATTERN = /^\s*(?:yes|publish|confirm|y)\b(?:\s+(?:please|thanks|thx))*\s*[.!]*\s*$/i;
const NO_PATTERN = /^\s*(?:no|nope|n|cancel|stop|decline|discard|nevermind|never\s*mind)\b(?:\s+(?:please|thanks|thx))*\s*[.!]*\s*$/i;

interface PostmarkAttachment {
  Name: string;
  Content: string;
  ContentType: string;
  ContentLength: number;
}

interface PostmarkInbound {
  From: string;
  FromFull?: { Email: string; Name: string };
  Subject?: string;
  MessageID: string;
  TextBody?: string;
  HtmlBody?: string;
  Headers?: Array<{ Name: string; Value: string }>;
  Attachments?: PostmarkAttachment[];
}

export default async (req: Request, _context: Context): Promise<Response> => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!checkBasicAuth(req)) return new Response('Unauthorized', { status: 401 });

  let inbound: PostmarkInbound;
  try {
    inbound = (await req.json()) as PostmarkInbound;
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  const sender = (inbound.FromFull?.Email || inbound.From || '').toLowerCase();
  const inReplyTo = headerValue(inbound, 'In-Reply-To') || '';
  // Accept both `<batch-uuid@...>` (standard) and `batch-uuid@...` (angle-brackets stripped by some servers).
  const batchMatch = inReplyTo.match(/<?\s*batch-([a-f0-9-]+)@/i);
  const trusted = isTrustedSender(sender);

  console.log(`Routing: sender=${sender}, inReplyTo=${inReplyTo.slice(0, 120)}, batchMatch=${batchMatch?.[1] ?? 'null'}, trusted=${trusted}`);

  await purgeOldPendingBatches().catch((e) => console.warn('purge failed (non-fatal):', e));

  // Batch replies are authenticated by UUID — skip the sender gate.
  // Unknown senders with no batch reply are treated as public photo submissions
  // (confirmation goes to reviewers, not back to the submitter).
  if (!batchMatch && !trusted) {
    // Throttle the public path before it spends: a full run is one Claude vision
    // call plus a reviewer email, so bulk mail to the parse address would run up
    // cost and flood reviewers. Trusted senders and UUID confirmations are exempt.
    if (!(await checkPublicRateLimit())) {
      console.warn(
        `Public submission dropped: ${MAX_PUBLIC_PER_HOUR}/hr rate limit exceeded (sender=${sender})`,
      );
      return new Response('OK', { status: 200 });
    }
    await handleNewPhoto(inbound, false).catch((e) =>
      console.error('Public photo handler error:', e),
    );
    return new Response('OK', { status: 200 });
  }

  try {
    if (batchMatch) {
      await handleConfirmationReply(batchMatch[1], inbound);
    } else {
      await handleNewPhoto(inbound, true);
    }
  } catch (err) {
    console.error('Handler error:', err);
    await safeReply(inbound, `Something went wrong: ${(err as Error).message}. Please try again.`);
  }

  return new Response('OK', { status: 200 });
};

function checkBasicAuth(req: Request): boolean {
  const expectedUser = process.env.POSTMARK_WEBHOOK_USER;
  const expectedPass = process.env.POSTMARK_WEBHOOK_PASS;
  if (!expectedUser || !expectedPass) return false;

  const header = req.headers.get('authorization') || '';
  if (!header.startsWith('Basic ')) return false;

  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    if (idx === -1) return false;
    return (
      safeEqual(decoded.slice(0, idx), expectedUser) &&
      safeEqual(decoded.slice(idx + 1), expectedPass)
    );
  } catch {
    return false;
  }
}

// Constant-time string compare so credential checks can't be teased apart by
// timing. timingSafeEqual throws on length mismatch, so guard the length first
// (the length itself is not the secret).
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function isTrustedSender(sender: string): boolean {
  const allowed = (process.env.ALLOWED_SENDER_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(sender);
}

// Global throttle for the PUBLIC (unknown-sender) path. One shared counter, not
// per-sender: the From address is forgeable, so a per-sender key is trivially
// evaded by varying it. Fail-open — a Blobs hiccup allows the request rather than
// dropping a real customer's photo. The read-modify-write is not atomic, so a
// concurrent burst can slightly overshoot the cap; that is fine for a spend
// ceiling. Trusted senders and UUID confirmations never reach here.
async function checkPublicRateLimit(): Promise<boolean> {
  const store = getStore(RATE_STORE);
  const key = 'public-global';
  const data = (await store
    .get(key, { type: 'json' })
    .catch(() => null)) as { count: number; windowStart: number } | null;

  const now = Date.now();
  if (!data || now - data.windowStart > ONE_HOUR_MS) {
    await store.setJSON(key, { count: 1, windowStart: now }).catch(() => {});
    return true;
  }
  if (data.count >= MAX_PUBLIC_PER_HOUR) return false;
  await store
    .setJSON(key, { count: data.count + 1, windowStart: data.windowStart })
    .catch(() => {});
  return true;
}

// Anti-spoofing gate for unattended auto-publish. The sender allowlist keys on
// the From header, which is trivially forgeable, so matching the allowlist alone
// must never trigger a publish. Postmark runs inbound mail through SpamAssassin
// and returns the results in X-Spam-Tests; DKIM_VALID_AU means the message
// carries a valid DKIM signature ALIGNED to the From (author) domain, which a
// spoofer cannot produce without that domain's private key. We require aligned
// DKIM specifically: SPF_PASS alone authenticates the envelope sender, not the
// header From, so it does not prove the claimed identity. A missing or
// unreadable header yields false, and the caller then falls back to the manual
// YES-gate rather than auto-publishing.
function senderPassedAuth(inbound: PostmarkInbound): boolean {
  const tests = (headerValue(inbound, 'X-Spam-Tests') || '')
    .split(',')
    .map((t) => t.trim().toUpperCase());
  return tests.includes('DKIM_VALID_AU');
}

function headerValue(inbound: PostmarkInbound, name: string): string | null {
  const target = name.toLowerCase();
  const hit = inbound.Headers?.find((h) => h.Name.toLowerCase() === target);
  return hit?.Value ?? null;
}

function stripEmailQuoting(raw: string): string {
  let body = raw;
  const onWroteMatch = body.match(/\n+On [\s\S]{0,300}?wrote:[ \t]*\n?/);
  if (onWroteMatch?.index !== undefined) body = body.slice(0, onWroteMatch.index);
  const outlookMatch = body.match(/\n+(From:|-+\s*Original Message\s*-+)/i);
  if (outlookMatch?.index !== undefined) body = body.slice(0, outlookMatch.index);
  body = body
    .split('\n')
    .filter((line) => !line.trim().startsWith('>'))
    .join('\n');
  const sigIdx = body.search(/\n--\s*\n/);
  if (sigIdx >= 0) body = body.slice(0, sigIdx);
  body = body.replace(/\n+(Sent from my (iPhone|iPad|Android|mobile device|Galaxy)[\s\S]*)$/i, '');
  body = body.replace(/\n+(Get Outlook for (iOS|Android)[\s\S]*)$/i, '');
  return body.trim();
}

function htmlToText(html: string): string {
  if (!html) return '';
  let s = html;
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, '');
  s = s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)));
  return s.replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').trim();
}

function extractReplyBody(inbound: PostmarkInbound): string {
  const textSource =
    inbound.TextBody && inbound.TextBody.trim()
      ? inbound.TextBody
      : htmlToText(inbound.HtmlBody || '');
  return stripEmailQuoting(textSource);
}

async function purgeOldPendingBatches() {
  const store = getStore(PENDING_STORE);
  const { blobs } = await store.list();
  const cutoff = Date.now() - PENDING_TTL_MS;
  let purged = 0;
  for (const blob of blobs) {
    const batch = (await store.get(blob.key, { type: 'json' })) as PendingBatch | null;
    if (!batch?.createdAt || new Date(batch.createdAt).getTime() < cutoff) {
      await store.delete(blob.key);
      purged++;
    }
  }
  if (purged > 0) console.log(`Purged ${purged} orphaned pending batches`);
}

async function handleNewPhoto(inbound: PostmarkInbound, trusted: boolean) {
  const image = (inbound.Attachments || []).find((a) =>
    (ALLOWED_IMAGE_TYPES as readonly string[]).includes(a.ContentType),
  );

  if (!image) {
    if (trusted) {
      await safeReply(
        inbound,
        "I didn't find a supported image attached (JPEG, PNG, GIF, or WebP). Please reply with a photo of the specials board.",
      );
    }
    return;
  }

  if (image.ContentLength > MAX_IMAGE_BYTES) {
    if (trusted) {
      await safeReply(
        inbound,
        `That image is too large (${(image.ContentLength / 1024 / 1024).toFixed(1)} MB, max 5 MB). Please resize and resend.`,
      );
    }
    return;
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');

  const result = await extractSpecialsFromImage({
    content: image.Content,
    contentType: image.ContentType,
    apiKey,
  });

  const authed = senderPassedAuth(inbound);
  console.log(
    `Vision result: confidence=${result.confidence}%, specials=${result.specials.length}, trusted=${trusted}, authed=${authed} (X-Spam-Tests=${headerValue(inbound, 'X-Spam-Tests') ?? 'none'})`,
  );

  if (result.specials.length === 0) {
    if (trusted) {
      await safeReply(
        inbound,
        "I couldn't read any specials from that image. Please send a clearer photo.",
      );
    }
    return;
  }

  const sourceImage: PendingImage = {
    content: image.Content,
    contentType: image.ContentType,
    name: image.Name || 'specials-photo',
  };

  // Auto-publish only when the sender is on the allowlist AND the message passed
  // aligned-DKIM auth AND vision is confident. A spoofed From that matches the
  // allowlist fails senderPassedAuth and falls through to the manual YES-gate
  // below (whose confirmation email, with the batch UUID, goes to the real From
  // address, so a spoofer never receives it and cannot confirm).
  if (trusted && authed && result.confidence >= AUTO_PUBLISH_THRESHOLD) {
    console.log(
      `Auto-publishing ${result.specials.length} specials (confidence ${result.confidence}% >= ${AUTO_PUBLISH_THRESHOLD}%, aligned-DKIM verified)`,
    );
    // Staff auto-publish carries no shoutout credit (nobody typed a name).
    const board = await storeBoardPhoto({
      batchId: crypto.randomUUID(),
      content: image.Content,
      contentType: image.ContentType,
    });
    await commitSpecialsToRepo({ specials: result.specials, board, credit: null, source: 'staff' });
    await safeReply(
      inbound,
      [
        `Auto-published ${result.specials.length} special${result.specials.length === 1 ? '' : 's'} (confidence ${result.confidence}%). Live in ~30 seconds.`,
        '',
        result.specials.map((s: Special, i: number) => {
          const parts = [`${i + 1}. ${s.name}`];
          if (s.price) parts.push(`   ${s.price.startsWith('$') ? s.price : '$' + s.price}`);
          if (s.description) parts.push(`   ${s.description}`);
          return parts.join('\n');
        }).join('\n'),
        '',
        'If anything looks wrong, send a corrected photo to republish.',
      ].join('\n'),
    );
    return;
  }

  // Below threshold, unauthenticated trusted sender, or public sender: create a
  // pending batch for manual review (trusted -> YES-gate reply; public -> reviewers).
  const sender = (inbound.FromFull?.Email || inbound.From || '').toLowerCase();
  const reviewerMode = !trusted;
  const batchId = crypto.randomUUID();

  const pending: PendingBatch = {
    batchId,
    specials: result.specials,
    originalSender: sender,
    originalMessageId: inbound.MessageID,
    createdAt: new Date().toISOString(),
    image: sourceImage,
    reviewerMode,
    submittedBy: reviewerMode ? sender : undefined,
    submissionSource: 'email',
    confidence: result.confidence,
    credit: null,
  };

  await getStore(PENDING_STORE).setJSON(batchId, pending);
  const link = approveUrl(batchId, pending.createdAt);

  const confidenceNote =
    trusted && result.confidence < AUTO_PUBLISH_THRESHOLD
      ? `\n(Confidence: ${result.confidence}% — below the ${AUTO_PUBLISH_THRESHOLD}% auto-publish threshold. Manual review needed.)`
      : '';

  if (reviewerMode) {
    // Public sender: route confirmation to reviewers.
    const reviewerEmails = getReviewerEmails();
    if (reviewerEmails.length === 0) {
      console.warn('REVIEWER_EMAILS not set — cannot route public submission');
      return;
    }
    const contextLine = `A photo was submitted by ${sender || 'an unknown sender'}.`;
    const itemCount = result.specials.length;
    const lowCountWarning = itemCount <= 3
      ? `\n⚠️ Only ${itemCount} item${itemCount === 1 ? '' : 's'} extracted — the photo may not show the full board. Check the image above before publishing.`
      : '';
    await sendDirectEmail({
      to: reviewerEmails.join(', '),
      subject: `Specials Submission — ${itemCount} item${itemCount === 1 ? '' : 's'} — Review Required`,
      body: buildEmailBody(
        result.specials,
        contextLine + '\n' + `I extracted ${itemCount} special${itemCount === 1 ? '' : 's'}:` + confidenceNote + lowCountWarning,
        null,
        link,
        inbound.FromFull?.Name,
      ),
      messageId: `<batch-${batchId}@copperlineeatery.com>`,
      image: sourceImage,
      link,
    });
  } else {
    // Trusted sender below threshold: send YES-gate back to them.
    await sendReply(inbound, {
      subject: replySubject(inbound.Subject),
      body: buildConfirmationEmailBody(result.specials, null, link) + confidenceNote,
      messageId: `<batch-${batchId}@copperlineeatery.com>`,
      image: sourceImage,
      link,
    });
  }
}

const BATCH_BUSY =
  'This board is being published right now. If it is not on the website in 5 minutes, reply YES again.';
const BATCH_GONE =
  'That batch has already been published, discarded, or expired. If you need to update specials again, send a fresh photo or use the specials form.';

async function handleConfirmationReply(batchId: string, inbound: PostmarkInbound) {
  const store = getStore(PENDING_STORE);
  const pending = await getPendingBatch(batchId);

  if (!pending) {
    await safeReply(inbound, BATCH_GONE);
    return;
  }

  const body = extractReplyBody(inbound);

  if (!body) {
    await safeReply(
      inbound,
      'I got an empty reply (no text body found in your message). Reply YES to publish, NO to discard, or send corrections like "Change item 2 to $14, remove item 4".',
    );
    return;
  }

  // Test YES/NO against the first non-empty line only.
  // Email signatures without the `-- ` delimiter survive stripEmailQuoting and would
  // otherwise cause "YES\nIan Chamberland\n..." to fall through to the corrections flow.
  const firstLine = body.split('\n').map((l) => l.trim()).find((l) => l.length > 0) || '';
  console.log(`Reply body (batch=${batchId}, len=${body.length}): ${body.slice(0, 200)}`);
  console.log(`First line for intent detection: ${JSON.stringify(firstLine)}`);

  if (YES_PATTERN.test(firstLine)) {
    // Not 'published' = the approve link got there first, or a run is still at it.
    const result = await publishPendingBatch(pending);
    if (result !== 'published') {
      await safeReply(inbound, result === 'busy' ? BATCH_BUSY : BATCH_GONE);
      return;
    }
    const count = pending.specials.length;
    await safeReply(
      inbound,
      `Published ${count} special${count === 1 ? '' : 's'}. The site will rebuild and go live in about 30 seconds.`,
    );
    return;
  }

  if (NO_PATTERN.test(firstLine)) {
    await store.delete(batchId);
    await safeReply(inbound, "Got it — discarding those specials, not publishing. Send a fresh photo when you're ready.");
    return;
  }

  let corrected: { specials: Special[]; credit: Credit | null };
  try {
    corrected = await applyCorrections(pending.specials, pending.credit ?? null, body);
  } catch (e) {
    console.error('Corrections failed:', e);
    await safeReply(
      inbound,
      `I couldn't apply those changes (${(e as Error).message}). Reply YES to publish the current list, NO to discard, or rephrase your corrections.`,
    );
    return;
  }

  if (corrected.specials.length === 0) {
    await safeReply(
      inbound,
      "I couldn't apply those changes — the result was empty. Reply YES to publish the current list, NO to discard, or rephrase your corrections.",
    );
    return;
  }

  const newBatchId = crypto.randomUUID();
  const newPending: PendingBatch = {
    batchId: newBatchId,
    specials: corrected.specials,
    originalSender: pending.originalSender,
    originalMessageId: pending.originalMessageId,
    createdAt: pending.createdAt,
    image: pending.image,
    reviewerMode: pending.reviewerMode,
    submittedBy: pending.submittedBy,
    submissionSource: pending.submissionSource,
    confidence: pending.confidence,
    credit: corrected.credit,
    emailedAt: new Date().toISOString(),
  };
  await store.setJSON(newBatchId, newPending);
  await store.delete(batchId);

  const link = approveUrl(newBatchId, newPending.createdAt);
  await sendReply(inbound, {
    subject: replySubject(inbound.Subject),
    body: buildCorrectedEmailBody(corrected.specials, corrected.credit, link),
    messageId: `<batch-${newBatchId}@copperlineeatery.com>`,
    image: pending.image,
    link,
  });
}

async function applyCorrections(
  current: Special[],
  currentCredit: Credit | null,
  userReply: string,
): Promise<{ specials: Special[]; credit: Credit | null }> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not set');

  const prompt = [
    'You help restaurant staff revise a list of daily specials and an optional "shoutout" credit for whoever submitted the board photo.',
    '',
    'CURRENT_SPECIALS (JSON):',
    JSON.stringify({ specials: current }, null, 2),
    '',
    'CURRENT_CREDIT (JSON; null means no shoutout is set today):',
    JSON.stringify(currentCredit),
    '',
    'STAFF_REPLY:',
    userReply,
    '',
    "Apply the staff's changes and return ONLY valid JSON in this shape (no commentary, no markdown fences):",
    '{ "specials": [ { "name": string, "description": string | null, "price": string | null } ], "credit": { "name": string, "from": string | null } | null }',
    '',
    'Rules:',
    '- Apply specific edits the staff describes to the specials (rename, re-price, remove, add, reorder). Preserve original order unless asked to reorder. Preserve price format (keep or drop "$" as written).',
    '- Only change "credit" if the reply clearly asks to add, change, or remove a shoutout (e.g. "credit Sarah from Chicopee", "thank John too", "remove the credit", "no credit"). If asked to remove it, return "credit": null.',
    '- If the reply does not mention a credit/shoutout at all, OMIT the "credit" key entirely from your response so the current one is preserved untouched.',
    '- If the staff reply is unclear or contains no concrete edits, return CURRENT_SPECIALS unchanged and omit "credit".',
  ].join('\n');

  const anthropic = new Anthropic({ apiKey });
  const response = await anthropic.messages.create({
    model: TEXT_MODEL,
    max_tokens: 1024,
    messages: [{ role: 'user', content: prompt }],
  });

  const textBlock = response.content.find((c) => c.type === 'text');
  if (!textBlock || textBlock.type !== 'text') throw new Error('Correction response had no text block');
  const result = parseCorrectionResult(textBlock.text);
  return { specials: result.specials, credit: result.credit === undefined ? currentCredit : result.credit };
}

function buildConfirmationEmailBody(specials: Special[], credit: Credit | null, link: string | null): string {
  return buildEmailBody(
    specials,
    `I extracted ${specials.length} special${specials.length === 1 ? '' : 's'} from your photo:`,
    credit,
    link,
  );
}

function buildCorrectedEmailBody(specials: Special[], credit: Credit | null, link: string | null): string {
  return buildEmailBody(
    specials,
    `Updated specials (${specials.length} item${specials.length === 1 ? '' : 's'}):`,
    credit,
    link,
  );
}

function buildEmailBody(
  specials: Special[],
  header: string,
  credit: Credit | null,
  link: string | null,
  suggestedName?: string,
): string {
  const lines = specials.map((s, i) => {
    const parts = [`${i + 1}. ${s.name}`];
    if (s.price) parts.push(`   Price: ${s.price.startsWith('$') ? s.price : '$' + s.price}`);
    if (s.description) parts.push(`   ${s.description}`);
    return parts.join('\n');
  });
  const creditLine = formatCredit(credit);
  const suggestionNote =
    !creditLine && suggestedName
      ? ` (sender's name on the email: "${suggestedName}" — not applied automatically; reply e.g. "credit ${suggestedName}" to add it)`
      : '';
  return [
    header,
    '',
    ...lines,
    '',
    `Shoutout: ${creditLine || 'none'}${suggestionNote}`,
    'Replying YES publishes this photo, and the shoutout above (if any), publicly on the specials page.',
    '',
    'Reply YES to publish on the website.',
    'Reply NO to discard.',
    'Reply with corrections (e.g. "Change item 2 to $14, remove item 4") and I\'ll revise the list.',
    'Reply with a credit (e.g. "credit Sarah from Chicopee" or "no credit") to add or remove the shoutout.',
    ...approveLines(link),
  ].join('\n');
}

function replySubject(original: string | undefined): string {
  const base = original || 'Specials';
  return base.toLowerCase().startsWith('re:') ? base : `Re: ${base}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildHtmlBody(body: string, cid: string, link: string | null): string {
  const textHtml = linkifyApproveUrl(escapeHtml(body).replace(/\n/g, '<br>'), link);
  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">',
    `<p style="margin:0 0 12px;">Here's the photo I read (check it against the list below):</p>`,
    `<img src="cid:${cid}" alt="Specials board photo" style="max-width:100%;height:auto;border:1px solid #ddd;border-radius:6px;margin-bottom:16px;" />`,
    `<div>${textHtml}</div>`,
    '</div>',
  ].join('\n');
}

// Send a reply to the inbound email's sender (or an optional override address).
async function sendReply(
  inbound: PostmarkInbound,
  opts: { subject: string; body: string; messageId?: string; image?: PendingImage; link?: string | null; to?: string },
) {
  const headers: Array<{ Name: string; Value: string }> = [];
  if (opts.messageId) headers.push({ Name: 'Message-ID', Value: opts.messageId });
  if (inbound.MessageID) {
    const ref = inbound.MessageID.startsWith('<') ? inbound.MessageID : `<${inbound.MessageID}>`;
    headers.push({ Name: 'In-Reply-To', Value: ref });
    headers.push({ Name: 'References', Value: ref });
  }

  await sendDirectEmail({
    to: opts.to || inbound.FromFull?.Email || inbound.From,
    subject: opts.subject,
    body: opts.body,
    messageId: opts.messageId,
    image: opts.image,
    link: opts.link,
    extraHeaders: headers,
  });
}

// Send an email to an arbitrary address (no inbound context required).
async function sendDirectEmail(opts: {
  to: string;
  subject: string;
  body: string;
  messageId?: string;
  image?: PendingImage;
  link?: string | null; // the approve link inside body, if any
  extraHeaders?: Array<{ Name: string; Value: string }>;
}) {
  const token = process.env.POSTMARK_SERVER_TOKEN;
  const from = process.env.SPECIALS_FROM_ADDRESS;
  if (!token || !from) throw new Error('POSTMARK_SERVER_TOKEN or SPECIALS_FROM_ADDRESS not set');

  const headers: Array<{ Name: string; Value: string }> = [...(opts.extraHeaders || [])];
  if (opts.messageId && !headers.find((h) => h.Name === 'Message-ID')) {
    headers.push({ Name: 'Message-ID', Value: opts.messageId });
  }

  let htmlBody: string | undefined;
  let attachments: Array<{ Name: string; Content: string; ContentType: string; ContentID: string }> | undefined;
  if (opts.image) {
    const cid = `specials-source-${(opts.messageId || 'photo').replace(/[^a-zA-Z0-9]/g, '')}`;
    htmlBody = buildHtmlBody(opts.body, cid, opts.link ?? null);
    attachments = [
      {
        Name: opts.image.name,
        Content: opts.image.content,
        ContentType: opts.image.contentType,
        ContentID: `cid:${cid}`,
      },
    ];
  }

  const client = new ServerClient(token);
  await client.sendEmail({
    From: from,
    ReplyTo: REPLY_TO_ADDRESS,
    To: opts.to,
    Subject: opts.subject,
    TextBody: opts.body,
    HtmlBody: htmlBody,
    Attachments: attachments,
    Headers: headers.length > 0 ? headers : undefined,
    TrackLinks: Models.LinkTrackingOptions.None, // the approve link must not pass through a tracking redirect
    MessageStream: 'outbound',
  });
}

async function safeReply(inbound: PostmarkInbound, body: string) {
  try {
    await sendReply(inbound, { subject: replySubject(inbound.Subject), body });
  } catch (e) {
    console.error('Failed to send reply:', e);
  }
}
