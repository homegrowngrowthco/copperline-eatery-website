import type { Config, Context } from '@netlify/functions';
import {
  getPendingBatch,
  isLiveBoard,
  publishPendingBatch,
  verifyApproveToken,
  wasPublished,
  type PendingBatch,
} from './lib/approve';
import { ALLOWED_IMAGE_TYPES, formatCredit, readLiveBoard } from './lib/specials';
import { PHONE, PHONE_DISPLAY } from '../../src/data/restaurant';

// The approve link in a specials review email (op #2004). GET only ever shows
// the board and a Publish button, because mail scanners open links on their own;
// the button's POST publishes, through the same publishPendingBatch() as a YES reply.

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The look follows src/styles/global.css (header, .page-header band, .btn, the
// two-column board of /specials). That stylesheet has a new hashed name on every
// build, so a function cannot link it; the rules used here are copied. The fonts
// are the copies in public/print/fonts, which keep their names.
const STYLES = `
@font-face{font-family:Oswald;font-weight:600 700;font-display:swap;src:url(/print/fonts/oswald-latin-600-normal.woff2) format("woff2")}
@font-face{font-family:Merriweather;font-weight:400;font-display:swap;src:url(/print/fonts/merriweather-latin-400-normal.woff2) format("woff2")}
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:Merriweather,serif;color:#1A1A1A;line-height:1.6;background:#F4F1DE;min-height:100vh;display:flex;flex-direction:column}
a{color:#C1121F}
a:hover{color:#9A0E18}
.top{background:#fff;border-bottom:3px solid #C1121F;box-shadow:0 2px 8px rgba(0,0,0,.1);position:relative}
.top div{max-width:1400px;margin:0 auto;padding:12px 20px;display:flex;align-items:center;justify-content:space-between;gap:20px}
.top img{height:50px;width:auto;display:block}
.top nav{display:flex;gap:25px}
.top nav a{font:600 .95rem Oswald,sans-serif;letter-spacing:1px;text-transform:uppercase;text-decoration:none;color:#264653;padding:6px 0}
.top nav a:hover{color:#C1121F}
.band{background:#264653;color:#fff;padding:30px 20px;text-align:center}
h1{font:600 2.5rem/1.2 Oswald,sans-serif}
.band p{font-size:1.1rem;opacity:.9;margin-top:10px}
main{flex:1;width:100%;max-width:1000px;margin:0 auto;padding:40px 20px 56px}
.board{display:grid;grid-template-columns:minmax(260px,380px) 1fr;gap:44px;align-items:start}
.board.no-photo{grid-template-columns:minmax(0,600px);justify-content:center}
.board>img{width:100%;height:auto;display:block;border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,.15)}
.items{list-style:none;border-top:2px solid #264653}
.items li{padding:12px 0;border-bottom:1px solid rgba(38,70,83,.22)}
.items b{display:flex;justify-content:space-between;align-items:baseline;gap:16px;font:600 1.2rem/1.35 Oswald,sans-serif;color:#264653}
.items i{font:400 .95rem Merriweather,serif;color:#1A1A1A;white-space:nowrap}
.items span{display:block;font-size:.92rem;color:#555}
.credit{margin:16px 0 0}
.effect{margin:24px 0 18px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:12px 24px;border:2px solid #C1121F;border-radius:8px;background:#C1121F;color:#fff;font:600 1rem/1.2 Oswald,sans-serif;letter-spacing:.04em;text-transform:uppercase;text-decoration:none;cursor:pointer}
.btn:hover{background:#9A0E18;border-color:#9A0E18;color:#fff}
.btn:focus-visible{outline:3px solid #264653;outline-offset:3px}
form .btn{width:100%;font-size:1.1rem;min-height:54px}
.wrong{margin-top:18px;font-size:.95rem}
.note{max-width:600px;margin:0 auto;font-size:1.05rem;line-height:1.8}
.note .btn{margin-top:26px}
.foot{background:#264653;color:#F4F1DE;padding:20px;text-align:center;font-size:.88rem}
.foot a{color:#F4F1DE;white-space:nowrap}
@media (max-width:767px){
.top img{height:40px}
.top nav{gap:16px}
.top nav a{font-size:.85rem;letter-spacing:.5px}
.band{padding:24px 20px}
h1{font-size:1.8rem}
.band p{font-size:1rem}
main{padding:26px 20px 44px}
.board{grid-template-columns:1fr;gap:26px}
.board>img{max-width:420px;margin:0 auto}
.note .btn{width:100%}
}
`;

// netlify.toml headers cover static files only, so a function sets its own.
// no-referrer and no-store keep the signed link out of other sites and caches.
const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

function page(status: number, title: string, lead: string, bodyHtml: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} - The Copperline Eatery</title>
<link rel="icon" href="/favicon.ico" sizes="any">
<style>${STYLES}</style>
</head>
<body>
<header class="top"><div>
<a href="/"><img src="/logo.webp" alt="The Copperline Eatery" width="1200" height="324"></a>
<nav><a href="/menu">Menu</a><a href="/specials">Specials</a></nav>
</div></header>
<div class="band"><h1>${escapeHtml(title)}</h1>${lead ? `<p>${escapeHtml(lead)}</p>` : ''}</div>
<main>
${bodyHtml}
</main>
<footer class="foot">The Copperline Eatery, 409 Broadway, Chicopee, MA 01020. <a href="tel:${PHONE.replace(/[^+\d]/g, '')}">${PHONE_DISPLAY}</a></footer>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      ...PRIVATE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

// Every state other than the confirm page: what happened, what to do next, a way back.
const message = (status: number, title: string, text: string): Response =>
  page(status, title, '', `<div class="note"><p>${escapeHtml(text)}</p><a class="btn" href="/specials">See the specials page</a></div>`);

const alreadyPublished = (): Response =>
  message(
    200,
    'This board is already published',
    'You are all set. Nothing was changed just now. If you do not see it on the specials page yet, give it a minute or two and refresh.',
  );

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
      const price = s.price ? `<i>${escapeHtml(s.price.startsWith('$') ? s.price : '$' + s.price)}</i>` : '';
      return `<li><b>${escapeHtml(s.name)}${price}</b>${s.description ? `<span>${escapeHtml(s.description)}</span>` : ''}</li>`;
    })
    .join('\n');
  const credit = formatCredit(pending.credit);
  const photo = photoOf(pending) ? `<img src="/specials-approve?t=${escapeHtml(token)}&amp;photo=1" alt="The specials board photo that was sent in">` : '';
  return page(
    200,
    'Publish this specials board?',
    `Sent in ${sentIn}`,
    `<div class="board${photo ? '' : ' no-photo'}">
${photo}
<div>
<ul class="items">
${items}
</ul>
${credit ? `<p class="credit">Thank-you line: ${escapeHtml(credit)}</p>` : ''}
<p class="effect">${photo ? 'Check the list against the photo. Pressing the button puts both on the public specials page.' : 'Open the email to compare the list with the photo. Pressing the button puts the list on the public specials page.'} It also posts the board to the restaurant's Facebook page, unless a board already went up there this week.</p>
<form method="post" action="/specials-approve">
<input type="hidden" name="t" value="${escapeHtml(token)}">
<button class="btn" type="submit">Publish this board</button>
</form>
<p class="wrong">Something wrong? Do not press the button. Reply to the review email with the correction, and a new link comes back.</p>
</div>
</div>`,
  );
}

function photoOf(pending: PendingBatch): { content: string; contentType: string } | null {
  const image = pending.image;
  return image && (ALLOWED_IMAGE_TYPES as readonly string[]).includes(image.contentType) ? image : null;
}

export default async (req: Request, _context: Context): Promise<Response> => {
  const isPost = req.method === 'POST';
  if (!isPost && req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
  }

  const query = new URL(req.url).searchParams;
  let token = query.get('t') || '';
  if (isPost) {
    const form = await req.formData().catch(() => null);
    const value = form?.get('t');
    token = typeof value === 'string' ? value : '';
  }

  const check = verifyApproveToken(token);
  if (!check.ok) {
    return check.reason === 'expired'
      ? message(410, 'This link has expired', 'Nothing was published. A board can be published for 7 days after it is sent in. Send a fresh photo of the board, and a new review email comes back.')
      : message(403, 'This link is not valid', 'Nothing was published. Part of the link may be missing. Open it again from the review email, or reply YES to that email instead.');
  }

  try {
    // The photo of a waiting board, for the confirm page. Same signed token, never cached.
    if (!isPost && query.get('photo')) {
      const waiting = await getPendingBatch(check.batchId);
      const photo = waiting && photoOf(waiting);
      if (!photo) return new Response('Not found', { status: 404, headers: PRIVATE_HEADERS });
      return new Response(new Uint8Array(Buffer.from(photo.content, 'base64')), {
        headers: { ...PRIVATE_HEADERS, 'Content-Type': photo.contentType },
      });
    }

    if (await wasPublished(check.batchId)) return alreadyPublished();
    const pending = await getPendingBatch(check.batchId);
    if (!pending) {
      return message(
        410,
        'This board is no longer waiting',
        'It was already published, thrown out, or replaced by a corrected list. If you sent a correction, use the link in the newest email. To start over, send a fresh photo.',
      );
    }

    const live = await readLiveBoard();
    if (isLiveBoard(live, pending)) return alreadyPublished();
    // An old email's link must not put last week's board over this week's.
    if (live?.updatedAt && new Date(live.updatedAt).getTime() > new Date(pending.createdAt).getTime()) {
      return message(
        409,
        'A newer board is already on the website',
        'Nothing was changed, and most likely there is nothing for you to do. If you do want this older board up instead, reply YES to its email.',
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
        'Someone pressed the button or replied YES a moment ago. Look at the specials page in 5 minutes. If the board is not there, open the link in the email again and press the button once more.',
      );
    }
    return message(
      200,
      'The board is published',
      'The website updates in a minute or two. If no board has gone up on the Facebook page this week, that post follows by itself. There is nothing else to do.',
    );
  } catch (e) {
    console.error('Approve link failed:', e);
    return message(
      502,
      'We could not finish that',
      'The website did not confirm, so the board may or may not be up. Wait a minute, then open the link in the email again. It will tell you if the board is already published, or let you try once more.',
    );
  }
};

export const config: Config = { path: '/specials-approve' };
