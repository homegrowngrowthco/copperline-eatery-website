// Pure helpers for the weekly specials post to the Facebook Page (op #1658;
// Facebook only since op #1889, Ian on claude-projects-ops #154, 2026-11-22 and
// 2026-12-08: "Facebook only for now"). No network and no git here, so
// scripts/social-post.selftest.mjs can test every rule offline. The runner is
// scripts/social-post.mjs; the trigger is .github/workflows/social-post.yml.

export const SITE = 'https://copperlineeatery.com';
export const SPECIALS_URL = `${SITE}/specials`;
export const GRAPH_VERSION = 'v27.0'; // latest Graph API version on 2026-11-17 (changelog: introduced 2026-11-04)
export const TAG_PREFIX = 'social-posted';
// Facebook is the only platform. Instagram was removed on purpose (Ian, #154);
// adding it back means new code, not a setting.
export const ALL_PLATFORMS = ['facebook'];
export const CAPTION_MAX = 2200; // kept short on purpose; Facebook itself allows far more
// Ian's hashtags, exactly these, in this order, always last (#154, 2026-12-08).
export const HASHTAGS = '#copperline #breakfast #chicopee #massachusetts #westernmass';
export const DEFAULT_MAX_AGE_DAYS = 6; // a board older than this is never posted (Saturday board, through Friday)

// Same rule as src/pages/specials/[date].astro: the board's date is updatedAt's
// first 10 characters, so the post and the archive page agree on the date.
export function boardDate(data) {
  const u = data && typeof data.updatedAt === 'string' ? data.updatedAt : '';
  return /^\d{4}-\d{2}-\d{2}/.test(u) ? u.slice(0, 10) : null;
}

// ISO 8601 week, e.g. 2026-11-14 -> "2026-W46". The idempotency key is the
// week, not the date, so a same-week correction (Saturday board, Sunday fix)
// never posts a second time.
export function isoWeek(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`bad date: ${dateStr}`);
  const day = d.getUTCDay() || 7; // Monday=1 .. Sunday=7
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of this week decides the year
  const year = d.getUTCFullYear();
  const jan1 = new Date(Date.UTC(year, 0, 1, 12));
  const week = Math.ceil(((d - jan1) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function tagName(platform, weekKey) {
  return `${TAG_PREFIX}/${platform}/${weekKey}`;
}

// `git ls-remote --tags origin` output -> Set of tag names.
export function parseLsRemoteTags(text) {
  const out = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/\trefs\/tags\/(.+?)(\^\{\})?$/);
    if (m) out.add(m[1]);
  }
  return out;
}

export function parsePlatforms(str) {
  const list = String(str || ALL_PLATFORMS.join(','))
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const p of list) {
    if (!ALL_PLATFORMS.includes(p)) throw new Error(`unknown platform "${p}" (allowed: ${ALL_PLATFORMS.join(', ')})`);
  }
  return [...new Set(list)];
}

// Deterministic text cleanup: the vision extraction can return em or en dashes
// (banned in anything this project publishes) and stray whitespace. Built from
// char codes so this file itself carries no dash characters.
export const DASH_CHARS = String.fromCharCode(0x2013, 0x2014);
const DASH_RE = new RegExp(`\\s*[${DASH_CHARS}]\\s*`, 'g');
export function cleanText(s) {
  return String(s ?? '')
    .replace(DASH_RE, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();
}

// "a" | "a and b" | "a, b and c"
export function listJoin(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// The usual plate sides. A "with" group made only of these is the sides; any
// other group is what the dish comes with (a topping or filling).
const SIDE = /^(\d+\s+)?(eggs?|toast|home ?fries|homefries|fries|hash ?browns?|potatoes|fruit( cup)?)$/i;

// The board is written in diner shorthand ("w/ 2 eggs n toast n home fries,
// w/ onions + peppers"). Read it as "with" groups of parts and spell it out:
// toppings first, then the sides, as one comma list with a single final "and".
// Nothing is added; parts only move between groups when the groups are clear.
export function plainDesc(s) {
  const text = cleanText(s).replace(/\bw\/\s*/gi, 'with ').replace(/\s+/g, ' ').trim();
  if (!/^with\s/i.test(text)) return { kind: 'note', text };
  const groups = text
    .replace(/^with\s+/i, '')
    .split(/\s*,?\s+with\s+/i)
    // Split only on the board's own separators (comma, "+", a lone "n"), never on a
    // written "and", so a name like "mac and cheese" stays whole.
    .map((g) => g.split(/\s*,\s*|\s*\+\s*|\s+n\s+/i).map((p) => p.trim()).filter(Boolean))
    .filter((g) => g.length);
  const isSides = (g) => g.every((p) => SIDE.test(p));
  const sides = groups.filter(isSides);
  const other = groups.filter((g) => !isSides(g));
  if (other.length === 1 && sides.length >= 1) {
    return { kind: 'with', text: `${listJoin(other[0])}, ${listJoin(sides.flat())}` };
  }
  return { kind: 'with', text: listJoin(groups.flat()) };
}

export function formatItem(item) {
  const name = cleanText(item && item.name);
  if (!name) return null;
  const d = plainDesc(item.description);
  const price = cleanText(item.price);
  let line = name;
  if (d.text && d.kind === 'with') line = `${name} with ${d.text}`;
  else if (d.text) line = `${name} (${d.text.charAt(0).toLowerCase()}${d.text.slice(1)})`;
  return `${line}${price ? `, ${price}` : ''}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// "2026-12-05" -> "Saturday, December 5"
export function longDate(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// updatedAt is stamped by commitSpecialsToRepo (netlify/functions/lib/specials.ts)
// at the moment the board is published to the site, so it is the day the board
// went up. The caption uses that day in Chicopee's time zone, so an evening
// publish is not read as the next day (UTC).
export function wentUpDate(data) {
  const u = data && typeof data.updatedAt === 'string' ? data.updatedAt : '';
  const t = new Date(u);
  if (!u || Number.isNaN(t.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'long', day: 'numeric' }).formatToParts(t);
  const get = (k) => parts.find((p) => p.type === k)?.value;
  return `${get('month')} ${get('day')}`;
}

// "06:00" -> "6 a.m.", "13:30" -> "1:30 p.m.", "12:00" -> "noon"
export function clock(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return null;
  const h = Number(m[1]), min = m[2];
  if (h === 12 && min === '00') return 'noon';
  const h12 = h % 12 || 12;
  return `${h12}${min === '00' ? '' : `:${min}`} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

// Ian (2026-12-08): only the weekend hours. One line from OPENING_HOURS:
// "Weekend hours: Saturday 6 a.m. to 1:30 p.m., Sunday 7 a.m. to 1 p.m."
export function weekendHours(specs) {
  if (!Array.isArray(specs)) return null;
  const byDay = new Map();
  for (const s of specs) {
    for (const d of [].concat(s.dayOfWeek || [])) byDay.set(d, `${clock(s.opens)} to ${clock(s.closes)}`);
  }
  const parts = ['Saturday', 'Sunday'].filter((d) => byDay.get(d)).map((d) => `${d} ${byDay.get(d)}`);
  return parts.length ? `Weekend hours: ${parts.join(', ')}` : null;
}

// Ian (2026-12-08): ask for a review, alternating by the board's ISO week:
// odd week = Yelp (it needs more reviews), even week = Google. With no Yelp
// link set, every week asks for Google.
export function reviewLine(data, facts = {}) {
  const date = boardDate(data);
  const weekNo = date ? Number(isoWeek(date).split('-W')[1]) : 0;
  const yelp = weekNo % 2 === 1 && facts.yelpUrl;
  if (yelp) return `If you have a minute, a Yelp review helps us a lot: ${facts.yelpUrl}`;
  if (facts.googleReviewUrl) return `If you have a minute, a Google review helps us a lot: ${facts.googleReviewUrl}`;
  return null;
}

// facts come from src/data/restaurant.ts (the runner loads it): street, town,
// the OPENING_HOURS specs and the two review links. Nothing in the caption is
// written here by hand except the plain connecting words.
export function buildCaption(data, { max = CAPTION_MAX, facts = {} } = {}) {
  const items = (data && Array.isArray(data.specials) ? data.specials : []).map(formatItem).filter(Boolean);
  const date = wentUpDate(data);
  const head = date ? `New Specials: ${date}` : 'New Specials';
  const where = facts.street && facts.town ? `Find us at ${facts.street} in ${facts.town}.` : null;
  const info = [where, weekendHours(facts.hours)].filter(Boolean);
  const review = reviewLine(data, facts);
  const tail = [
    ...(info.length ? [...info, ''] : []),
    ...(review ? [review, ''] : []),
    HASHTAGS,
  ].join('\n');
  const compose = (list, more) =>
    [head, '', ...list.map((l) => `• ${l}`), ...(more ? ['• and more on the board'] : []), '', tail].join('\n');
  let kept = items.slice();
  let caption = compose(kept, false);
  while (caption.length > max && kept.length > 1) {
    kept = kept.slice(0, -1);
    caption = compose(kept, true);
  }
  // Never cut the hashtags off: drop items first (above); this is a last resort.
  return caption.length > max ? caption.slice(0, max - HASHTAGS.length - 2) + '\n\n' + HASHTAGS : caption;
}

// The board photo through the Netlify Image CDN, 1080 wide as a JPEG, not
// cropped, so the whole board shows. Same CDN the site already uses for og:image.
export function imageFor(data) {
  const key = data && data.board && data.board.key;
  if (!key || !/^[A-Za-z0-9._-]+$/.test(key)) return null;
  return `${SITE}/.netlify/images?url=/specials-board/${key}&w=1080&fm=jpg&q=85`;
}

// Decide what to post. Returns { action: 'skip', reason } or
// { action: 'post', date, week, caption, image, targets, warnings }, where each
// target is { platform, tag, mode: 'photo' | 'link' }.
export function plan({ data, postedTags = new Set(), now = new Date(), maxAgeDays = DEFAULT_MAX_AGE_DAYS, platforms = ALL_PLATFORMS, facts = {} }) {
  const date = boardDate(data);
  if (!date) return { action: 'skip', reason: 'specials.json has no updatedAt date' };
  if (!Array.isArray(data.specials) || data.specials.filter((s) => formatItem(s)).length === 0) {
    return { action: 'skip', reason: 'the current board has no specials' };
  }
  const ageDays = (now.getTime() - new Date(`${date}T00:00:00Z`).getTime()) / 86400000;
  if (ageDays > maxAgeDays + 1) {
    return { action: 'skip', reason: `board ${date} is older than ${maxAgeDays} days; not posting a stale board` };
  }
  const week = isoWeek(date);
  const image = imageFor(data);
  const warnings = [];
  const targets = [];
  const already = [];
  for (const platform of platforms) {
    const tag = tagName(platform, week);
    if (postedTags.has(tag)) {
      already.push(platform);
      continue;
    }
    if (platform !== 'facebook') continue; // belt and braces: only Facebook is ever a target
    targets.push({ platform, tag, mode: image ? 'photo' : 'link' });
  }
  if (targets.length === 0) {
    const why = already.length ? `already posted for ${week} (${already.join(', ')})` : 'nothing to post';
    return { action: 'skip', reason: why, warnings };
  }
  if (!image) warnings.push(`board ${date} has no photo; posting the list with a link to ${SPECIALS_URL} instead`);
  return { action: 'post', date, week, caption: buildCaption(data, { facts }), image, targets, warnings };
}
