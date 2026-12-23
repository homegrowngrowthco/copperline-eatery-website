#!/usr/bin/env node
// Offline selftest for the blog engine rules of op #1986: the 4-week event lead
// (lib/event-lead.mjs) and the event-aware hours-block check
// (lib/hours-block.mjs). No API call, no file writes.
// Usage: node scripts/blog-engine.selftest.mjs

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventWindow, startsInLeadWindow, mondaysOf, LEAD_DAYS } from './lib/event-lead.mjs';
import { clockTimes, dinerMinutes, hoursBlock } from './lib/hours-block.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iso = (d) => d.toISOString().slice(0, 10);
const diner = dinerMinutes(resolve(repoRoot, 'src/data/restaurant.ts'));
const jan18 = mondaysOf('2027-01')[2];

const lectures = `The [Springfield Museums lecture series](https://example.org) starts Thursday, January 7, with talks at 10:30 a.m., 1 p.m. and 6 p.m. on Thursdays, plus 11 am Saturday sessions and a 7 pm finale. Breakfast with us first.`;
const hoursList = `We're open Monday through Friday 6 a.m. to 2 p.m., Saturday 6 a.m. to 1:30 p.m., Sunday 7 a.m. to 1 p.m.`;
const fourDiner = `Doors open at 6 a.m. on race day, Saturday we close at 1:30 p.m., and Sunday we open at 7 a.m. and close at 1 p.m.`;
const threeClosing = `Breakfast is served until we close (2 p.m. on weekdays, 1:30 p.m. on Saturday, 1 p.m. on Sunday).`;
const raceMorning = `The race starts at 9 a.m. We open at 7 a.m. on Sundays, so come by before. We close at 1 p.m.`;
const fourAny = `Lunch at 11 am, a nap at 3 pm, tea at 4 pm and dinner at 6 pm.`;

const checks = [
  [LEAD_DAYS === 28, 'the lead is 28 days'],
  [iso(eventWindow('2027-01').start) === '2027-02-01' && iso(eventWindow('2027-01').end) === '2027-03-07', 'January 2027 posts research events starting 2027-02-01 to 2027-03-07'],
  [iso(jan18) === '2027-01-18', 'the third Monday of January 2027 is 01-18'],
  [!startsInLeadWindow('2027-01-07', jan18), 'a series that began 01-07 cannot be the 01-18 post'],
  [!startsInLeadWindow('2027-02-14', jan18), 'an event 27 days out is too soon'],
  [startsInLeadWindow('2027-02-15', jan18), 'an event exactly 28 days out qualifies'],
  [startsInLeadWindow('2027-02-28', jan18) && !startsInLeadWindow('2027-03-01', jan18), 'the pick window is 14 days (28 to 41 days out)'],
  [clockTimes('6 a.m., 1:30 p.m., 12 pm, 12 am').join() === '360,810,720,0', 'clock times parse a.m., p.m., noon and midnight'],
  [['06:00', '07:00', '13:00', '13:30', '14:00'].every((t) => diner.has(Number(t.slice(0, 2)) * 60 + Number(t.slice(3)))), "the diner's opening and closing times are read from restaurant.ts"],
  [(() => { const r = hoursBlock(lectures, { diner, isEvent: true }); return !r.error && /5 clock times/.test(r.warning ?? ''); })(), 'an event post that lists 5 session times warns and is not dropped'],
  [Boolean(hoursBlock(hoursList, { diner, isEvent: true }).error), 'a real hours list fails, even in an event post'],
  [Boolean(hoursBlock(fourDiner, { diner, isEvent: true }).error), "4 of the diner's own times fail"],
  [!hoursBlock(threeClosing, { diner, isEvent: false }).error, 'the approved breakfast-all-day line (3 closing times) still passes'],
  [(() => { const r = hoursBlock(raceMorning, { diner, isEvent: true }); return !r.error && !r.warning; })(), 'an event time plus two diner times passes'],
  [Boolean(hoursBlock(fourAny, { diner, isEvent: false }).error), 'a non-event post keeps the 4 clock times rule'],
  [!hoursBlock('Breakfast runs until 2 p.m.', { diner, isEvent: false }).error, 'one inline time passes'],
];

let bad = 0;
for (const [ok, name] of checks) {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${name}`);
  if (!ok) bad++;
}
console.log(bad ? `blog-engine selftest: ${bad} FAIL` : 'blog-engine selftest: all ok');
process.exit(bad ? 1 : 0);
