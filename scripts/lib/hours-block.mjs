// "Reads like an hours block" check for blog posts (op #1549 rule, made
// event-aware in op #1986). The old check failed any post with 4 clock times,
// so a local-event post that named an event's sessions (the 2027-01-18
// Springfield Museums lectures post, dropped twice on 2026-12-23) could never
// pass. An hours block is the DINER's hours, so the hard rule now counts only
// the diner's own opening and closing times. Posts that are not event posts
// keep the old 4-times rule too; an event post with 4 or more times only warns
// (the prompt asks for one event time at most, and a person reviews every post).

import { readFileSync } from 'node:fs';

const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s*(a\.m\.|p\.m\.|am\b|pm\b)/gi;

// Minutes after midnight for each clock time in the text, in order.
export function clockTimes(text) {
  const out = [];
  for (const m of String(text).matchAll(TIME_RE)) {
    let h = Number(m[1]) % 12;
    if (/^p/i.test(m[3])) h += 12;
    out.push(h * 60 + Number(m[2] ?? 0));
  }
  return out;
}

// The diner's opening and closing times, read from OPENING_HOURS in src/data/restaurant.ts.
export function dinerMinutes(restaurantTsPath) {
  const src = readFileSync(restaurantTsPath, 'utf8');
  const set = new Set();
  for (const m of src.matchAll(/(?:opens|closes):\s*'(\d{2}):(\d{2})'/g)) set.add(Number(m[1]) * 60 + Number(m[2]));
  if (!set.size) throw new Error(`no opens/closes times found in ${restaurantTsPath}`);
  return set;
}

// { error, warning } strings or null. isEvent: the post's frontmatter kind is 'local-event'.
export function hoursBlock(body, { diner, isEvent }) {
  const times = clockTimes(body);
  const weekdayRange = /\bmonday\s+(?:through|to|-)\s+friday\b/i.test(body);
  const dinerCount = times.filter((t) => diner.has(t)).length;
  const tail = 'mention one time inline only where the topic needs it';
  if (weekdayRange) return { error: `reads like an hours block ("Monday through Friday"); ${tail}`, warning: null };
  // 4, the old rule's limit: the approved 2026-12-14 post names the 3 closing times because its topic needs them.
  if (dinerCount >= 4) return { error: `reads like an hours block (${dinerCount} of the diner's own opening or closing times); ${tail}`, warning: null };
  if (!isEvent && times.length >= 4) return { error: `reads like an hours block (${times.length} clock times); ${tail}`, warning: null };
  if (isEvent && times.length >= 4) return { error: null, warning: `${times.length} clock times in an event post; give one event time and link the source page for the schedule` };
  return { error: null, warning: null };
}
