// Local-pack + competitor re-measure for copperlineeatery.com (DataForSEO, read-only, ~$0.15 per run).
// PAID: every real run spends money. Ask Ian first (his rule, op #1402); the dated run is
// copperline-12wk-gate-2 on 2027-02-22.
//
// Pulls (1) the Google local pack + top organic for a set of breakfast/catering queries from FOUR
// coordinates (pack results are proximity-sensitive; a single pull at the restaurant's own
// coordinates is proximity-biased and over-reports pack rank), and (2) the nearby breakfast/
// brunch/diner/cafe Google listings (rating, reviews, GBP photo count, claimed, website domain).
// With --aio (OFF by default, about $0.024 more) it also pulls 4 queries, mobile and desktop, with
// the AI Overview text loaded and records whether the overview names Copperline.
//
// Usage (creds are DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD in growth-engine/.env):
//   node --env-file=C:/Users/Ian/OneDrive/Documents/claude_projects/growth-engine/.env scripts/local-pack-check.mjs [--out=audits/local-pack-<date>.json] [--aio]
// Offline replay, no network and no creds (the selftest uses it):
//   node scripts/local-pack-check.mjs --fixture=scripts/fixtures/local-pack-response.json [--aio] [--out=<file>]
//
// Fixed in op #1889 (found in the 2026-11-21 gate run, audits/GATE-12WK-2026-11-21.md):
// - Organic: Google now wraps result links as google.com/goto?url=<encrypted>, so DataForSEO
//   reports the domain as google.com and the old domain match read "absent" everywhere. The site
//   is now read from the item's breadcrumb, then (only when nothing else is readable) its title.
// - Listings: business_listings/search is DataForSEO's database, not a live read, and its review
//   counts were weeks old. Review counts and ratings now come from the live local pack of this same
//   run where the business appears there; every other row is labelled with its database date.
// - The missing-creds message named the old relative ../../growth-engine path.
// First used for audits/AUDIT-GROWTH-2026-08-29.md. Compare against that file's section 3.3 / 3.4.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ENV_FILE = 'C:/Users/Ian/OneDrive/Documents/claude_projects/growth-engine/.env';
export const POINTS = {
  'restaurant (409 Broadway)': '42.146927,-72.579556',
  'chicopee city hall': '42.1487,-72.6079',
  'springfield downtown': '42.1015,-72.5898',
  'holyoke center': '42.2043,-72.6162',
};
export const QUERIES = ['breakfast near me', 'breakfast chicopee ma', 'brunch chicopee ma', 'lunch chicopee ma', 'catering chicopee ma', 'breakfast catering near me', 'diner near me'];
// The 4 queries of the 2026-11-21 AI Overview pull, from the restaurant's own coordinates.
export const AIO_QUERIES = ['breakfast catering near me', 'catering chicopee ma', 'best breakfast in chicopee ma', 'breakfast catering chicopee ma'];
export const AIO_DEVICES = ['mobile', 'desktop'];
const US = /copperline/i;
const OUR_HOST = /(^|\.)copperlineeatery\.com$/i;
// A title naming Copperline on one of these sites is a listing about us, not our site.
const THIRD_PARTY = /yelp|tripadvisor|doordash|grubhub|uber ?eats|facebook|instagram|linkedin|nextdoor|restaurantji|restaurant ?guru|menupix|allmenus|mapquest|yellow ?pages|foursquare|zomato|opentable|masslive|wwlp|wikipedia/i;
const STALE_DAYS = 30;

export function hostOf(s) {
  try {
    return new URL(s).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// True when Google wrapped the result link (google.com/goto?url=...).
export function isWrapped(item) {
  const host = (item.domain || hostOf(item.url) || '').toLowerCase();
  return /(^|\.)google\.com$/.test(host) && /\/goto\?/.test(String(item.url || ''));
}

// The real site of an organic result. A wrapped link carries it in the breadcrumb
// ("https://copperlineeatery.com > menu", with a U+203A separator).
export function organicHost(item) {
  if (!isWrapped(item)) return (item.domain || hostOf(item.url) || '').toLowerCase() || null;
  const first = String(item.breadcrumb || '').split(/\s+[\u203A>]\s+/)[0].trim();
  if (!first || !/\./.test(first)) return null;
  return hostOf(/^https?:\/\//i.test(first) ? first : `https://${first}`);
}

// How an organic result was recognised as copperlineeatery.com: 'domain', 'breadcrumb',
// 'title' (wrapped, no readable site, the title names us and no other site), or null.
export function ourOrganicMatch(item) {
  const host = organicHost(item);
  if (host) return OUR_HOST.test(host) ? (isWrapped(item) ? 'breadcrumb' : 'domain') : null;
  if (!isWrapped(item)) return null;
  const text = `${item.title || ''} ${item.website_name || ''}`;
  return US.test(text) && !THIRD_PARTY.test(text) ? 'title' : null;
}

export function summarizeSerp(items) {
  const pack = items
    .filter((i) => i.type === 'local_pack' || i.type === 'map')
    .map((i) => ({ title: i.title, rating: i.rating?.value, votes: i.rating?.votes_count }));
  const organicItems = items.filter((i) => i.type === 'organic');
  const organic = organicItems.map((i) => ({ rank: i.rank_group, domain: organicHost(i), wrapped: isWrapped(i), title: i.title }));
  const usPack = pack.findIndex((p) => US.test(p.title || '')) + 1;
  const ours = organicItems.find((i) => ourOrganicMatch(i));
  const usOrg = ours ? ours.rank_group : null;
  const usOrgMatch = ours ? ourOrganicMatch(ours) : null;
  const wrapped = organicItems.filter(isWrapped).length;
  const unreadable = organicItems.filter((i) => isWrapped(i) && !organicHost(i)).length;
  const ai = items.some((i) => i.type === 'ai_overview');
  return { pack, organic: organic.slice(0, 10), usPack, usOrg, usOrgMatch, wrapped, unreadable, ai };
}

const norm = (s) => String(s || '').toLowerCase().replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');

// Freshest review count per business seen in any live local pack of this run.
export function livePackCounts(serp) {
  const best = new Map();
  for (const row of Object.values(serp)) {
    for (const p of row.pack || []) {
      if (p.votes == null) continue;
      const k = norm(p.title);
      const prev = best.get(k);
      if (!prev || p.votes > prev.votes) best.set(k, { rating: p.rating, votes: p.votes });
    }
  }
  return best;
}

export function listingFromApi(r) {
  return {
    title: r.title, category: r.category, rating: r.rating?.value, votes: r.rating?.votes_count, photos: r.total_photos,
    claimed: r.is_claimed, domain: r.domain, city: r.address_info?.city, place_id: r.place_id,
    attributes: r.attributes?.available_attributes, dbUpdated: r.last_updated_time || null,
  };
}

// Overlay live pack counts onto the database listings and label where each count came from.
export function freshenListings(listings, serp, pulledAt) {
  const live = livePackCounts(serp);
  const now = new Date(pulledAt).getTime();
  return listings.map((l) => {
    const t = l.dbUpdated ? new Date(String(l.dbUpdated).replace(' +00:00', 'Z').replace(' ', 'T')).getTime() : NaN;
    const dbAgeDays = Number.isNaN(t) ? null : Math.floor((now - t) / 86400000);
    const hit = live.get(norm(l.title));
    if (hit) return { ...l, dbVotes: l.votes, dbRating: l.rating, votes: hit.votes, rating: hit.rating, countsFrom: 'live pack', dbAgeDays };
    return { ...l, countsFrom: dbAgeDays == null ? 'database, date unknown' : `database, ${dbAgeDays} days old`, dbAgeDays };
  });
}

export function summarizeAio(items) {
  const ai = items.find((i) => i.type === 'ai_overview');
  if (!ai) return { aio: false, aioMentionsUs: false, refs: [] };
  const refs = (ai.references || []).map((r) => ({ domain: r.domain, url: r.url, title: r.title }));
  const text = [ai.text, ai.markdown, ...(ai.items || []).map((x) => `${x.title || ''} ${x.text || ''} ${x.markdown || ''}`)].join(' ');
  const aioMentionsUs = US.test(text) || refs.some((r) => US.test(r.title || '') || OUR_HOST.test(hostOf(r.url) || ''));
  return { aio: true, aioMentionsUs, refs };
}

export function parseArgs(argv) {
  const get = (name) => {
    const a = argv.find((x) => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : null;
  };
  return { out: get('out'), fixture: get('fixture'), aio: argv.includes('--aio') };
}

export async function run(argv = process.argv.slice(2), env = process.env, log = console.log) {
  const args = parseArgs(argv);
  let post;
  if (args.fixture) {
    // Replay a saved response: no creds, no network, no cost.
    const fx = JSON.parse(readFileSync(args.fixture, 'utf8'));
    globalThis.fetch = async (url) => { throw new Error(`fixture mode made a network call: ${url}`); };
    post = async (path, body) => {
      if (path.includes('business_listings')) return fx.listings;
      return body?.[0]?.load_async_ai_overview ? fx.aio : fx.serp;
    };
  } else {
    const login = env.DATAFORSEO_LOGIN, pw = env.DATAFORSEO_PASSWORD;
    if (!login || !pw) {
      log(`DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD not in env (run with --env-file=${ENV_FILE})`);
      return 1;
    }
    const auth = 'Basic ' + Buffer.from(`${login}:${pw}`).toString('base64');
    post = async (path, body) => {
      const r = await fetch('https://api.dataforseo.com/v3' + path, { method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (j.status_code !== 20000) throw new Error(`${path}: ${j.status_code} ${j.status_message}`);
      return j;
    };
  }
  const outPath = args.out || (args.fixture ? null : `local-pack-${new Date().toISOString().slice(0, 10)}.json`);

  let cost = 0;
  const out = { pulledAt: new Date().toISOString(), serp: {}, listings: [] };

  for (const [point, coord] of Object.entries(POINTS)) {
    log(`\n=== from ${point} ===`);
    for (const q of QUERIES) {
      const j = await post('/serp/google/organic/live/advanced', [{ keyword: q, location_coordinate: coord, language_code: 'en', device: 'mobile', os: 'android', depth: 20 }]);
      cost += j.cost || 0;
      const s = summarizeSerp(j.tasks?.[0]?.result?.[0]?.items || []);
      out.serp[`${point}|${q}`] = s;
      const org = s.usOrg ? `#${s.usOrg}${s.usOrgMatch === 'title' ? ' (by title)' : ''}` : s.unreadable ? `absent? (${s.unreadable} unreadable links)` : 'absent';
      log(`${q.padEnd(28)} pack ${s.usPack ? '#' + s.usPack : 'ABSENT'}  organic ${org}${s.ai ? '  [AI overview]' : ''}  | ${s.pack.map((p) => `${p.title} ${p.rating}/${p.votes}`).join(' | ')}`);
    }
  }

  const bl = await post('/business_data/business_listings/search/live', [{ categories: ['breakfast_restaurant', 'brunch_restaurant', 'diner', 'family_restaurant', 'cafe', 'coffee_shop', 'creperie'], location_coordinate: '42.146927,-72.579556,12', filters: [['rating.votes_count', '>=', 20]], order_by: ['rating.votes_count,desc'], limit: 100 }]);
  cost += bl.cost || 0;
  const CHAINS = /mcdonald|dunkin|starbucks|panera|ihop|denny|friendly|cracker barrel|wendy|burger king|tim horton|taco bell|chick-fil|olive garden|longhorn|applebee|chili|sonic|golden corral|barnes/i;
  out.listings = freshenListings((bl.tasks?.[0]?.result?.[0]?.items || []).map(listingFromApi), out.serp, out.pulledAt);
  const stale = out.listings.filter((l) => l.countsFrom !== 'live pack' && (l.dbAgeDays == null || l.dbAgeDays > STALE_DAYS));
  log(`\n=== listings within 12 km, >= 20 reviews, chains hidden (${out.listings.length} total) ===`);
  log('reviews and rating: "live" = this run\'s local pack; otherwise DataForSEO\'s database (age shown). Photos are always the database figure.');
  for (const r of out.listings.filter((x) => !CHAINS.test(x.title))) {
    const src = r.countsFrom === 'live pack' ? `live (db ${r.dbVotes})` : r.countsFrom;
    log(`${String(r.votes).padStart(5)}  ${r.rating}  ${(US.test(r.title) ? '>> ' : '   ') + r.title.padEnd(38).slice(0, 38)}  ${(r.city || '').padEnd(16)}  photos=${String(r.photos).padEnd(5)} claimed=${r.claimed}  ${r.domain || '(no website)'}  [${src}]`);
  }
  if (stale.length) log(`note: ${stale.length} listing row(s) carry database counts older than ${STALE_DAYS} days or undated; read them as approximate.`);

  if (args.aio) {
    out.aio = {};
    log('\n=== AI Overviews (from 409 Broadway, --aio) ===');
    for (const q of AIO_QUERIES) {
      for (const device of AIO_DEVICES) {
        const j = await post('/serp/google/organic/live/advanced', [{ keyword: q, location_coordinate: POINTS['restaurant (409 Broadway)'], language_code: 'en', device, ...(device === 'mobile' ? { os: 'android' } : {}), depth: 10, load_async_ai_overview: true }]);
        cost += j.cost || 0;
        const a = summarizeAio(j.tasks?.[0]?.result?.[0]?.items || []);
        out.aio[`${q}|${device}`] = a;
        log(`${q.padEnd(32)} ${device.padEnd(8)} ${a.aio ? (a.aioMentionsUs ? 'AI Overview, names Copperline' : 'AI Overview, does not name Copperline') : 'none'}`);
      }
    }
  }

  out.cost = cost;
  if (outPath) writeFileSync(outPath, JSON.stringify(out, null, 2));
  log(`\ncost $${cost.toFixed(3)}${outPath ? `  ->  ${outPath}` : '  (fixture replay, nothing written)'}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run().then((code) => process.exit(code), (err) => {
    console.error(err.message);
    process.exit(1);
  });
}
