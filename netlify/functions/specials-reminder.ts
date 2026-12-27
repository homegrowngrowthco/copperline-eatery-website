import type { Config } from '@netlify/functions';
import { getStore } from '@netlify/blobs';
import { ServerClient, Models } from 'postmark';
import { approveLines, approveUrl, getPendingBatch, linkifyApproveUrl, type PendingBatch } from './lib/approve';
import { PENDING_STORE, readLiveUpdatedAt } from './lib/specials';

// One reminder for a board nobody has approved (op #2004). Hourly; Netlify runs
// scheduled functions on the production deploy only. It publishes nothing.
const REPLY_TO_ADDRESS = 'specials-bot@parse.copperlineeatery.com'; // the site's own bot address, pii-scan: allow
const REMINDER_STORE = 'specials-reminders';
const HOUR_MS = 60 * 60 * 1000;
const REMIND_AFTER_MS = 2 * HOUR_MS;
const REMIND_UNTIL_MS = 48 * HOUR_MS;

const done = (): Response => new Response('OK');

async function newestPending(): Promise<PendingBatch | null> {
  const { blobs } = await getStore(PENDING_STORE).list();
  let newest: PendingBatch | null = null;
  for (const { key } of blobs) {
    const batch = await getPendingBatch(key);
    if (batch?.createdAt && (!newest || batch.createdAt > newest.createdAt)) newest = batch;
  }
  return newest;
}

function withDollar(price: string): string {
  return price.startsWith('$') ? price : `$${price}`;
}

function toHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br>');
}

export default async (): Promise<Response> => {
  const token = process.env.POSTMARK_SERVER_TOKEN;
  const from = process.env.SPECIALS_FROM_ADDRESS;
  if (!token || !from) {
    console.error('Reminder: POSTMARK_SERVER_TOKEN or SPECIALS_FROM_ADDRESS not set');
    return done();
  }

  // Only the newest board: an older one is most likely a photo that was sent twice.
  const batch = await newestPending();
  if (!batch) return done();
  const waited = Date.now() - new Date(batch.emailedAt || batch.createdAt).getTime();
  if (waited < REMIND_AFTER_MS || waited > REMIND_UNTIL_MS) return done();
  const live = await readLiveUpdatedAt();
  if (live && new Date(live).getTime() >= new Date(batch.createdAt).getTime()) return done();

  // The same people the review email went to.
  const recipients = (batch.reviewerMode ? process.env.REVIEWER_EMAILS || '' : batch.originalSender)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (recipients.length === 0) return done();

  // Claim first, so two runs can never send two reminders.
  const reminders = getStore(REMINDER_STORE);
  const claim = await reminders.setJSON(batch.batchId, { at: new Date().toISOString() }, { onlyIfNew: true });
  if (!claim.modified) return done();

  const url = approveUrl(batch.batchId, batch.createdAt);
  const n = batch.specials.length;
  const body = [
    `A specials board (${n} item${n === 1 ? '' : 's'}) is still waiting for a yes, so it is not on the website.`,
    'If you already replied YES, that reply did not arrive.',
    '',
    ...batch.specials.map((s, i) => `${i + 1}. ${s.name}${s.price ? `, ${withDollar(s.price)}` : ''}`),
    ...approveLines(url),
    '',
    'You can also reply YES to this email to publish it, or NO to discard it. The photo is in the first email. This is the only reminder.',
  ].join('\n');

  try {
    await new ServerClient(token).sendEmail({
      From: from,
      ReplyTo: REPLY_TO_ADDRESS,
      To: recipients.join(', '),
      Subject: `Reminder: specials board not published yet (${n} item${n === 1 ? '' : 's'})`,
      TextBody: body,
      HtmlBody: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;">${linkifyApproveUrl(toHtml(body), url)}</div>`,
      // Same batch-<id> prefix, so inbound-email routes a reply; a different host,
      // so a mail client does not drop it as a copy of the first email.
      Headers: [{ Name: 'Message-ID', Value: `<batch-${batch.batchId}@reminder.copperlineeatery.com>` }],
      TrackLinks: Models.LinkTrackingOptions.None,
      MessageStream: 'outbound',
    });
    console.log(`Reminder sent: batch=${batch.batchId}`);
  } catch (e) {
    console.error('Reminder failed, the next hourly run tries again:', e);
    await reminders.delete(batch.batchId).catch(() => {});
  }
  return done();
};

export const config: Config = { schedule: '@hourly' };
