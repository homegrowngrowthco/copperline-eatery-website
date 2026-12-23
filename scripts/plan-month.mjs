#!/usr/bin/env node
// Plans one month of weekly posts (op #1549, blog redesign 2026-11-08).
// No API call: deterministic picks from the researched events file and the
// customer-question queue in content/backlog.json.
//
// One slot per Monday of the month, pubDate = that Monday (the post goes
// live that morning; see src/lib/publish-window.mjs). Odd weeks try a local
// event first, even weeks a customer question first, each falling back to
// the other, so the month is a mix of local guide and question posts.
// A specials post is never a weekly slot: --specials-extra adds it as an
// extra item on the Thursday after the first Monday.
//
// Usage: node scripts/plan-month.mjs --month=2026-12 --events=<events.json>
//          --out=<plan.json> [--exclude=id1,id2] [--taken=YYYY-MM-DD,...] [--specials-extra]
//
// A Monday that already has a post (any file in src/content/blog/ with that
// pubDate, or a date passed in --taken for open draft PRs) is skipped as
// kind 'taken' (op #1715: the 11-20 run drafted December a second time on
// top of four merged December posts).
//        node scripts/plan-month.mjs --self-test   (fixtures only)
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAY, mondaysOf, startsInLeadWindow } from './lib/event-lead.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iso = (d) => d.toISOString().slice(0, 10);

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)=(.*)$/);
    return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true];
  }),
);

// op #1986 (Ian, 2026-12-23: "at least 4 weeks"): an event post goes live at
// least LEAD_DAYS before its event STARTS; the rule lives in lib/event-lead.mjs.
export { mondaysOf };

const DAYTIME = new Set(['morning', 'daytime', 'all-day', 'multi-day']);

export function plan({ month, events, questions, exclude = new Set(), postExists = () => false, taken = new Set(), specialsExtra = false }) {
  const usedEvents = new Set();
  const usedQuestions = new Set();
  const items = [];

  const pickEvent = (monday) => {
    const candidates = events
      .filter((e) => !usedEvents.has(e.id) && !exclude.has(e.id) && !postExists(e.id))
      .filter((e) => startsInLeadWindow(e.startDate, monday))
      .sort((a, b) => (DAYTIME.has(b.timeOfDay) ? 1 : 0) - (DAYTIME.has(a.timeOfDay) ? 1 : 0) || a.startDate.localeCompare(b.startDate));
    const main = candidates[0];
    if (!main) return null;
    usedEvents.add(main.id);
    // Up to two more events starting the same week as the main one, for a short "also that week" line.
    const mainStart = new Date(`${main.startDate}T00:00:00Z`).getTime();
    const also = candidates
      .slice(1)
      .filter((e) => Math.abs(new Date(`${e.startDate}T00:00:00Z`).getTime() - mainStart) <= 6 * DAY)
      .slice(0, 2);
    for (const e of also) usedEvents.add(e.id);
    return { kind: 'local-event', id: main.id, event: main, alsoEvents: also };
  };

  const pickQuestion = () => {
    const q = questions.find((x) => !usedQuestions.has(x.id) && !exclude.has(x.id) && !postExists(x.id));
    if (!q) return null;
    usedQuestions.add(q.id);
    return { kind: 'customer-question', id: q.id, question: q };
  };

  mondaysOf(month).forEach((monday, i) => {
    if (taken.has(iso(monday))) {
      items.push({ slot: i + 1, pubDate: iso(monday), kind: 'taken', id: null });
      return;
    }
    const eventFirst = i % 2 === 0;
    const item = eventFirst ? pickEvent(monday) ?? pickQuestion() : pickQuestion() ?? pickEvent(monday);
    if (item) items.push({ slot: i + 1, pubDate: iso(monday), ...item });
    else items.push({ slot: i + 1, pubDate: iso(monday), kind: 'empty', id: null });
  });

  if (specialsExtra) {
    const first = mondaysOf(month)[0];
    items.push({ slot: 'extra', pubDate: iso(new Date(first.getTime() + 3 * DAY)), kind: 'specials-extra', id: `specials-board-${month}` });
  }
  return items;
}

function selfTest() {
  // December 2026 Mondays: 12-07, 12-14, 12-21, 12-28. Week 1 (12-07) may pick an event starting 2027-01-04 to 2027-01-17.
  const events = [
    { id: 'parade-2026-12-05', startDate: '2026-12-05', endDate: '2026-12-05', timeOfDay: 'morning' },
    { id: 'lights-2026-11-25', startDate: '2026-11-25', endDate: '2027-01-03', timeOfDay: 'evening' },
    { id: 'race-2026-12-12', startDate: '2026-12-12', endDate: '2026-12-12', timeOfDay: 'morning' },
    { id: 'lectures-2027-01-07', startDate: '2027-01-07', endDate: '2027-03-25', timeOfDay: 'daytime' },
    { id: 'market-2027-01-02', startDate: '2027-01-02', endDate: '2027-01-02', timeOfDay: 'morning' },
    { id: 'concert-2027-01-09', startDate: '2027-01-09', endDate: '2027-01-09', timeOfDay: 'evening' },
  ];
  const questions = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }];
  const p = plan({ month: '2026-12', events, questions, specialsExtra: true });
  const checks = [
    [p.filter((x) => x.slot !== 'extra').length === 4, 'December 2026 has 4 Mondays'],
    [p[0].pubDate === '2026-12-07', 'first slot is Monday 2026-12-07'],
    [p.every((x) => x.kind === 'specials-extra' || x.slot !== 'extra'), 'specials post only as the extra'],
    [p.find((x) => x.slot === 'extra')?.pubDate === '2026-12-10', 'extra lands on Thursday'],
    [p[0].kind === 'local-event' && p[0].id === 'lectures-2027-01-07', 'week 1 picks the daytime event starting 4 to 6 weeks out (the 12-12 race and 01-02 market are too soon)'],
    [p[0].alsoEvents.map((e) => e.id).join() === 'concert-2027-01-09', 'the also line holds an event starting the same week'],
    [!p.some((x) => ['race-2026-12-12', 'parade-2026-12-05', 'lights-2026-11-25'].includes(x.id)), 'events under 4 weeks out or already started are never picked'],
    [p[2].kind === 'customer-question', 'week 3 falls back to a question when no event starts 4 to 6 weeks out'],
    [p[1].kind === 'customer-question' && p[1].id === 'q1', 'week 2 is a question'],
    [new Set(p.map((x) => x.id)).size === p.length, 'no topic used twice'],
    [plan({ month: '2026-12', events, questions, exclude: new Set(['q1']) })[1].id === 'q2', 'excluded ids are skipped'],
    [(() => {
      const t = plan({ month: '2026-12', events, questions, taken: new Set(['2026-12-07', '2026-12-21']) });
      return t[0].kind === 'taken' && t[0].id === null && t[2].kind === 'taken' && Boolean(t[1].id) && Boolean(t[3].id);
    })(), 'Mondays that already have a post are skipped'],
    [plan({ month: '2026-12', events, questions, taken: new Set(mondaysOf('2026-12').map(iso)) }).every((x) => x.id === null), 'a fully taken month plans nothing'],
  ];
  let bad = 0;
  for (const [ok, name] of checks) {
    console.log(`${ok ? 'ok' : 'FAIL'}: ${name}`);
    if (!ok) bad++;
  }
  return bad ? 1 : 0;
}

if (args['self-test']) process.exit(selfTest());

if (!/^\d{4}-\d{2}$/.test(args.month ?? '') || !args.events || !args.out) {
  console.error('Usage: node scripts/plan-month.mjs --month=YYYY-MM --events=<events.json> --out=<plan.json> [--exclude=a,b] [--specials-extra]');
  process.exit(1);
}
const events = JSON.parse(readFileSync(args.events, 'utf8')).events ?? [];
const backlog = JSON.parse(readFileSync(resolve(repoRoot, 'content/backlog.json'), 'utf8'));
const exclude = new Set(String(args.exclude ?? '').split(',').map((s) => s.trim()).filter(Boolean));
const postExists = (id) => existsSync(resolve(repoRoot, 'src/content/blog', `${id}.md`));
const blogDir = resolve(repoRoot, 'src/content/blog');
const taken = new Set(String(args.taken ?? '').split(',').map((s) => s.trim()).filter(Boolean));
for (const f of readdirSync(blogDir).filter((n) => n.endsWith('.md'))) {
  const m = readFileSync(resolve(blogDir, f), 'utf8').match(/^pubDate:\s*(\d{4}-\d{2}-\d{2})/m);
  if (m) taken.add(m[1]);
}
const items = plan({ month: args.month, events, questions: backlog.questions ?? [], exclude, postExists, taken, specialsExtra: Boolean(args['specials-extra']) });
writeFileSync(args.out, JSON.stringify(items, null, 2) + '\n');
for (const it of items) console.log(`${it.pubDate} slot ${it.slot}: ${it.kind} ${it.id ?? (it.kind === 'taken' ? '(already has a post)' : '(nothing left to plan)')}`);
if (items.every((it) => it.id === null)) console.log('Every Monday of this month already has a post; nothing to draft.');
if (items.some((it) => it.kind === 'empty')) console.warn('warn: some weeks have no topic; add questions to content/backlog.json');
