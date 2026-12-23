// Lead time for local-event posts (Ian, 2026-12-23, op #1986: "at least 4
// weeks" ahead of dated events). A post that goes live on Monday M may only be
// about an event that STARTS between M + LEAD_DAYS and M + LEAD_DAYS +
// PICK_SPAN_DAYS - 1. An event that has already started, or starts sooner, is
// never picked. Shared by plan-month.mjs (the pick) and research-events.mjs
// (the window it researches), so the two can never disagree.

export const DAY = 86400000;
export const LEAD_DAYS = 28;
export const PICK_SPAN_DAYS = 14;

const toTime = (d) => new Date(`${d}T00:00:00Z`).getTime();

export function mondaysOf(month) {
  const [y, m] = month.split('-').map(Number);
  const out = [];
  for (let d = new Date(Date.UTC(y, m - 1, 1)); d.getUTCMonth() === m - 1; d = new Date(d.getTime() + DAY)) {
    if (d.getUTCDay() === 1) out.push(d);
  }
  return out;
}

// True when an event starting on startDate may be the topic of a post that goes live on monday (a Date).
export function startsInLeadWindow(startDate, monday) {
  const s = toTime(startDate);
  if (Number.isNaN(s)) return false;
  const from = monday.getTime() + LEAD_DAYS * DAY;
  const to = from + (PICK_SPAN_DAYS - 1) * DAY;
  return s >= from && s <= to;
}

// Every start date any post of this month can point at: first Monday + LEAD_DAYS to last Monday + LEAD_DAYS + span - 1.
export function eventWindow(month) {
  const mondays = mondaysOf(month);
  const start = new Date(mondays[0].getTime() + LEAD_DAYS * DAY);
  const end = new Date(mondays[mondays.length - 1].getTime() + (LEAD_DAYS + PICK_SPAN_DAYS - 1) * DAY);
  return { start, end };
}
