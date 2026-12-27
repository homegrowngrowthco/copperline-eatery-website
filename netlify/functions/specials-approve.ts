import type { Config, Context } from '@netlify/functions';
import { getPendingBatch, publishPendingBatch, verifyApproveToken, wasPublished, type PendingBatch } from './lib/approve';
import { formatCredit, readLiveUpdatedAt } from './lib/specials';

// The approve link in a specials review email (op #2004). GET only ever shows
// the board and a Publish button, because mail scanners open links on their own;
// the button's POST publishes, through the same publishPendingBatch() as a YES reply.

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// netlify.toml headers cover static files only, so a function sets its own.
// no-referrer and no-store keep the signed link out of other sites and caches.
function page(status: number, title: string, bodyHtml: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} | Copperline Eatery</title>
<style>
body{margin:0;background:#F4F1DE;color:#1A1A1A;font:17px/1.5 Georgia,serif}
main{max-width:34rem;margin:0 auto;padding:1.5rem 1.25rem 3rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 .75rem}
li{margin:0 0 .6rem}
small{display:block;font-size:.95rem;color:#555}
button{width:100%;padding:.9rem;border:0;border-radius:4px;background:#C1121F;color:#fff;font:bold 1.1rem Georgia,serif;cursor:pointer}
a{color:#C1121F}
</style>
</head>
<body><main>
<h1>${escapeHtml(title)}</h1>
${bodyHtml}
</main></body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

const message = (status: number, title: string, text: string): Response =>
  page(status, title, `<p>${escapeHtml(text)}</p>`);

const SPECIALS_LINK = '<p><a href="/specials">See the specials page</a></p>';

const alreadyPublished = (): Response =>
  page(200, 'This board is already published', `<p>Nothing more to do, and nothing was changed just now.</p>${SPECIALS_LINK}`);

function confirmPage(pending: PendingBatch, token: string): Response {
  const sentIn = new Date(pending.createdAt).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const items = pending.specials
    .map((s) => {
      const price = s.price ? `, ${s.price.startsWith('$') ? s.price : '$' + s.price}` : '';
      return `<li>${escapeHtml(s.name + price)}${s.description ? `<small>${escapeHtml(s.description)}</small>` : ''}</li>`;
    })
    .join('\n');
  return page(
    200,
    'Publish this specials board?',
    `<p>Sent in ${escapeHtml(sentIn)}. Check it against the photo in the email.</p>
<ol>${items}</ol>
<p>Shoutout: ${escapeHtml(formatCredit(pending.credit) || 'none')}</p>
<form method="post" action="/specials-approve">
<input type="hidden" name="t" value="${escapeHtml(token)}">
<button type="submit">Publish on the website</button>
</form>
<p>This puts the list, the photo and the shoutout on the public specials page. Something wrong? Close this page and reply to the email with the correction.</p>`,
  );
}

export default async (req: Request, _context: Context): Promise<Response> => {
  const isPost = req.method === 'POST';
  if (!isPost && req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
  }

  let token = '';
  if (isPost) {
    const form = await req.formData().catch(() => null);
    const value = form?.get('t');
    token = typeof value === 'string' ? value : '';
  } else {
    token = new URL(req.url).searchParams.get('t') || '';
  }

  const check = verifyApproveToken(token);
  if (!check.ok) {
    return check.reason === 'expired'
      ? message(410, 'This link has expired', 'A board can be published for 7 days after it is sent in. Nothing was published. Please send a fresh photo.')
      : message(403, 'This link is not valid', 'Nothing was published. Open the link from the review email again, or reply YES to that email.');
  }

  try {
    if (await wasPublished(check.batchId)) return alreadyPublished();
    const pending = await getPendingBatch(check.batchId);
    if (!pending) {
      return message(
        410,
        'This board is no longer waiting',
        'It was already published, discarded, or replaced by a corrected list. If you sent a correction, use the link in the newest email.',
      );
    }

    // An old email's link must not put last week's board over this week's.
    const live = await readLiveUpdatedAt();
    if (live && new Date(live).getTime() >= new Date(pending.createdAt).getTime()) {
      return message(
        409,
        'A newer board is already on the website',
        'Nothing was changed. If you still want this one up, reply YES to its email.',
      );
    }

    if (!isPost) return confirmPage(pending, token);

    const result = await publishPendingBatch(pending);
    console.log(`Approve link: batch=${check.batchId}, result=${result}`);
    if (result === 'already') return alreadyPublished();
    if (result === 'busy') {
      return message(
        409,
        'This board is being published right now',
        'Someone else just approved it. Give it a minute, then look at the specials page.',
      );
    }
    const n = pending.specials.length;
    return page(
      200,
      'Published',
      `<p>${n} special${n === 1 ? '' : 's'} sent to the website. The page updates in a minute or two.</p>${SPECIALS_LINK}`,
    );
  } catch (e) {
    console.error('Approve link failed:', e);
    return message(
      502,
      'Something went wrong',
      'The board may not have been published. Wait a minute and open the link again, or reply YES to the email.',
    );
  }
};

export const config: Config = { path: '/specials-approve' };
