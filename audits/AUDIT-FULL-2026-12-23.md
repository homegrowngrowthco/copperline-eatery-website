# Copperline Eatery: full website audit (security, Google indexing, SEO, design)

**Date:** 2026-12-23 (op #1989). Asked by Ian the same day, after op #1988 closed 11 Dependabot alerts: are we safe, is Google getting the new pages, and what would make the site look and work better.
**Baseline:** `AUDIT-SEO-2026-09-24.md`. **Status of this file:** findings and ranked fixes. The audit itself changed no code, content or setting. The design mockups are on draft PR 64, which is not merged.

## Verdict

1. **Nothing is unsafe.** npm audit 0, no secret in the git history, live security headers correct. Five medium hardening items: three ways a stranger could run up the Claude bill or send mail through the specials intake, the Netlify token reachable from PR runs, and Dependabot PRs that would fail red.
2. **Google is getting the new pages.** The sitemap is submitted and re-read, 59 of 62 URLs are indexed, and every new post was crawled 1 to 8 days after going live. No auto-submit is needed; IndexNow (Bing) is a bonus.
3. **The three changes that matter most:** (a) Dad's Google Business Profile session (the http website button still takes 77% of homepage clicks, and the 41% drop in non-branded clicks is in "near me" searches that ride on the listing); (b) real food photos plus the phone redesign on draft PR 64 (action bar, home first screen, specials list, catering order); (c) closing the three intake cost paths, with lighter blog images.

## Who does what (summary)

| Who | Items |
|---|---|
| Claude | Security fixes 1.1 to 1.5 and 1.8, 1.9; IndexNow filter and a "latest posts" strip; SEO fixes 3.1, 3.2, 3.4 to 3.9; design items 1 to 3, 5 to 8, 10, 11 |
| Ian | Dependabot security updates on (1 click); Anthropic monthly spend limit on the specials key; star `catering_inquiry_submit` in GA4; Request Indexing on 3 archive pages (optional); pull food and room photos from the restaurant's Facebook Page |
| Dad | Google Business Profile session (known); okay the photos; About page in the family's own words |

## 1. Security and dependencies

**Verdict: nothing is exploitable today.** `npm audit` is 0 (all dependencies, and production only). 0 open Dependabot alerts. No real secret anywhere in the git history (315 commits, 213,440 added lines, 17 key patterns; GitHub secret scanning and push protection are on). Live headers match `netlify.toml`. The weak spots are ways an outsider could run up the Claude bill or send mail through the specials intake, and some CI hardening.

| # | Severity | Finding | Where it runs | Fix | Effort | Who |
|---|---|---|---|---|---|---|
| 1.1 | Medium | The email intake trusts the From header to skip its 20 an hour cap. A forged trusted From costs one Claude vision call and one email each time. Auto-publish stays safe (it needs aligned DKIM). | `netlify/functions/inbound-email.ts` | Skip the cap only for a trusted sender that also passed DKIM | 30 min | Claude |
| 1.2 | Medium | A reply carrying a made-up batch id skips the sender gate and the cap; the bot mails back to the forged From, and the catch-all mails internal error text (for example "GITHUB_TOKEN or GITHUB_REPO not set") to whoever sent it. | `inbound-email.ts` | Drop unknown-batch replies from untrusted senders, send a generic error, cap that branch | 45 min | Claude |
| 1.3 | Medium | The web board upload has a 5 per IP per hour limit only: no global cap, no honeypot. Many IPs means unbounded Claude calls and reviewer emails. | `netlify/functions/submit-specials.ts` | Global hourly cap (about 30), a honeypot field; Ian sets a monthly spend limit on the specials Anthropic key | 1 h + 5 min | Claude, Ian |
| 1.4 | Medium | `deploy.yml` runs on pull requests with the Netlify deploy token. Fork PRs get no secrets, but anyone with write access could print the token from a PR branch. `netlify-cli@22` floats inside 22.x. | `.github/workflows/deploy.yml` | Split into a build-only PR job and a deploy job on master; pin netlify-cli exactly | 45 min | Claude |
| 1.5 | Medium | If Dependabot version PRs are switched on, every one goes red: Dependabot runs get no Netlify secret, so the deploy step fails. | `deploy.yml` | Skip the deploy step for `dependabot[bot]` | 10 min | Claude |
| 1.6 | Low | Dependabot security updates are off, so alerts never open a fix PR. | Repo settings | Settings > Code security > Dependabot security updates: Enable | 1 click | Ian |
| 1.7 | Low | `master` only blocks force-push and delete; no required check. Recorded as a deliberate non-fix while solo. | Repo | Optional ruleset: require the Deploy check to pass (no review needed) | 5 min | Ian |
| 1.8 | Low | No top-level `permissions:` in `deploy.yml` (repo default is read, so safe today). `contents: write` is workflow-wide in the blog and social workflows. | Workflows | `permissions: contents: read`; move write to job level | 15 min | Claude |
| 1.9 | Low | Actions pinned by tag, not commit SHA. Two `workflow_dispatch` inputs go straight into shell (write access needed to use them). | Workflows | Pin by SHA; pass inputs through `env:` | 30 min | Claude |
| 1.10 | Info | A Google Maps style key sits in the committed Lighthouse baseline JSON from 2026-05-16 (`_baseline/lighthouse-2026-05-16/contact-*.json`). Most likely Google's own embed key, not Copperline's. | Repo | If it is Copperline's own key, confirm it is referrer-restricted in GCP | 5 min | Ian |
| 1.11 | Info | Fonts are self-hosted now (CLAUDE.md still says Google Fonts link). One CSP connect host (`ingesteer.services-prod.nsvcs.net`) was never seen loading. No `security.txt`. | `netlify.toml`, CLAUDE.md | Fix the doc line; drop the host after a check; optional security.txt | 15 min | Claude |

**Packages a major version behind** (where each runs, proven with an esbuild metafile of each function, method checked on pdf-lib):

| Package | Installed > latest | Runs in |
|---|---|---|
| @anthropic-ai/sdk | 0.115 > 1.25 | 3 Netlify Functions (inbound-email, submit-specials, specials-board) and the blog engine at build time |
| @netlify/blobs | 10.7 > 11.1 | 3 Netlify Functions |
| @netlify/functions | 5.3 > 7.1 | types only, in no bundle |
| typescript | 6.0 > 7.1 | dev only |

No npm package ships to the browser: `dist/_astro` holds only the site's own script, CSS and fonts.

**Dependabot version updates: recommended,** with fix 1.5 first. Weekly npm with one grouped minor and patch PR, majors one PR each, and GitHub Actions monthly in one group. Expected: 4 to 6 PRs a month (first week: 1 grouped PR plus up to 4 majors).

Raw output: scratchpad `s1/` (npm-audit-*.json, npm-outdated.json, fn-metafile-summary.json, secret-scan-summary.json, headers-live.txt, gh-settings.txt).
Not checked: token scopes and Netlify env values (no access, by design); the fork PR approval setting (API refuses on public repos).

## 2. Is Google getting the new pages?

**Verdict: yes.** The sitemap (`sitemap-index.xml`) is submitted in Search Console (domain property `sc-domain:copperlineeatery.com`) with 0 errors and 0 warnings, and Google re-reads it on its own (last read 2026-12-13, when it listed 60 URLs; 09-16 at the last audit). Every new blog post was crawled 1 to 8 days after it went live. IndexNow only reaches Bing and Yandex; Google ignores it, and that is fine. No new "send to Google" mechanism is needed.

**Funnel (URL Inspection on every URL, 2026-12-23):** 62 URLs in the live sitemap > 62 inspected, 0 errors > **59 indexed** > 3 "Discovered, currently not indexed" (never crawled): `/specials/2026-11-07`, `/specials/2026-11-14`, `/specials/2026-11-21`. On 09-24: 43 URLs, 39 indexed; all 4 that were missing then are indexed now.

**Pages added since 09-24** (days from going live to Google's latest crawl; an upper bound on the first crawl):

| Page | Live | Last crawl | Days | State |
|---|---|---|---|---|
| /blog/grinchmas-saturday-springfield-museums-2026-12-05 | 11-30 | 12-01 | 1 | indexed |
| /blog/bright-nights-at-forest-park-2026-12-01 | 12-07 | 12-11 | 4 | indexed |
| /blog/festival-of-trees-2026-11-27 | 12-07 | 12-11 | 4 | indexed |
| /blog/do-you-serve-breakfast-all-day | 12-14 | 12-22 | 8 | indexed |
| /blog/first-night-northampton-2027-2026-12-31 | 12-21 | 12-22 | 1 | indexed |
| /blog/springfield-thunderbirds-vs-providence-bruins-2026-12-27 | 12-21 | 12-22 | 1 | indexed |
| /specials archives 09-26 to 12-19 (13 pages) | weekly | | 3 to 79 | 10 indexed, 3 not (11-07, 11-14, 11-21) |

**Scheduled posts:** all 10 posts dated on or before today are in the sitemap with lastmod equal to their pubDate, and `/blog` links all 10. None of the 5 future posts leaks (not in the sitemap, `/blog` or `llms.txt`; each URL returns 404). The Monday publish job runs the IndexNow ping (200 on 11-30, 12-08, 12-15, 12-21).

**Small issues found:**
- `scripts/indexnow-ping.mjs` sends every post file, live or not, so Bing is told about 5 future posts that 404 today, and it sends only the newest specials archive. Fix: filter through the publish window. 30 min, Claude.
- The home page links 1 of the 10 posts; the rest reach Google through `/blog` and the sitemap. A "latest posts" strip would add internal links. 30 min, Claude.
- The 3 unindexed archives are linked and in the sitemap, so Google is choosing to skip them (they share about 70% of their text). Options: Ian clicks Request Indexing on the 3 (5 min), or the old archives are noindexed (Ian's call; they exist to give each board a link, not to rank).
- The Monday cron starts late (up to about 13 hours after its 11:00 UTC slot); a post can go live Monday evening. GitHub's scheduler, no fix needed.
- Seen in passing: the blog draft run on 12-20 failed on an invalid Anthropic key; a re-run on 12-23 succeeded.

**Sitemap auto-submit through the Search Console API: not recommended.** It would cost about 1 hour plus an Ian step (a service account added as a Search Console user) and would buy almost nothing, since Google already crawls new posts within a week.

Raw output: scratchpad `s2/` (sitemaps.json, gsc-index-status.txt, sitemap-*.xml, publish-runs.txt).

## 3. SEO and technical health

**Verdict: technically cleaner than in September, but traffic is down, not up.** Crawl lint is clean on all 62 URLs (4 flags on 43 in September), the `/specials` layout shift is gone, schema prices match the menu 162 of 162, 0 internal broken links. Clicks fell 11% and non-branded clicks 41% against the previous 28 days, on flat impressions.

**Search Console, 28 days (11-23 to 12-20) vs the 28 before, with 09-24 baseline:**

| Metric | Now | Prior 28 days | 09-24 |
|---|---|---|---|
| Clicks / impressions | 614 / 12,020 | 692 / 12,082 | 514 / 9,594 |
| CTR / avg position | 5.1% / 9.8 | 5.7% / 9.4 | 5.4% / 12.4 |
| Branded clicks / impressions | 414 / 1,974 | 448 / 1,949 | 348 / 1,626 |
| Non-branded clicks / impressions | **43 / 5,461 (0.8%)** | 73 / 5,661 | 51 / 3,596 |
| Homepage clicks on http:// | 378 of 489 (77%) | 453 of 585 (77%) | 367 of 444 (83%) |
| /catering | 27 / 2,121 | 9 / 2,293 | 16 / 1,577 |
| Town pages (27 with impressions) | 13 / 1,647 | 8 / 1,294 | 8 / 1,092 |
| Blog (8 pages) | 13 / 2,452 | 11 / 2,590 | 1 / 486 |

Branded and non-branded rows cover the query rows Search Console returns (1,020); anonymised queries are in the totals only. Weekly clicks over the last 8 weeks: 167, 177, 189, 159, 137, 160, 158, 159 (flat). Most of the non-branded drop is "breakfast near me" style queries, which ride on the Google Business Profile, not the site. At 40 to 70 clicks a month, a 28-day swing is noisy.

**Lighthouse, mobile** (one run each; plus or minus about 10 performance points of lab noise):

| Page | Perf / A11y / BP / SEO | LCP | CLS |
|---|---|---|---|
| / | 89 / 100 / 77 / 100 | 3.3 s | 0 |
| /menu | 99 / 100 / 77 / 100 | 1.1 s | 0 |
| /catering | 98 / 100 / 77 / 100 | 1.0 s | 0 |
| /catering/quote | 95 / 98 / 73 / 100 | 0.9 s | 0 |
| /specials | 97 / 100 / 77 / 100 | 2.6 s | 0 (was 0.166) |
| /catering/springfield-ma | 94 / 100 / 77 / 100 | 2.7 s | 0 |
| a blog post | 90 / 100 / 77 / 100 | 3.3 s | 0 |
| /blog | 89 / 100 / 77 / 100 | 3.5 s | 0, but 2.4 MB of images |

Best Practices 77 is the accepted cap from the GA4 and Clarity cookies.

**GA4 catering funnel, last 90 days:** 4,725 sessions > 274 sessions on `/catering` (5.8%) > 126 sessions on `/catering/quote` > **8 quote submits + 2 inquiry submits** (10 leads; 10 views of the thank-you page agree). Quote submits by landing page: home 7, `/catering` 1. By source: Google organic 4, Bing organic 3, direct 1. Phone taps 244, DoorDash taps 120, menu PDF downloads 115. About 49 sessions are Netlify preview hosts, not filtered out.

**Findings:**

| # | Severity | Finding | Fix | Effort | Who |
|---|---|---|---|---|---|
| 3.1 | Medium | `/blog` ships 2.4 MB of images on a phone; blog and town heroes are raw JPGs up to 538 KB (9 images over 200 KB out of 109) | Serve them through the Netlify image CDN as WebP at 900 px or less, add a size gate to the blog gates | 1 to 2 h | Claude |
| 3.2 | Medium | LCP images load without priority (home specials thumbnail, town and blog heroes); the 1200 px logo is shown at 194 px on every page | `fetchpriority="high"` on the LCP image, a sized logo | 30 min | Claude |
| 3.3 | Medium | `catering_inquiry_submit` is still not a GA4 key event; preview hosts pollute GA4 | Ian stars the event in GA4 (Admin > Data display > Events); Claude adds a hostname filter | 5 min + 15 min | Ian, Claude |
| 3.4 | Low | 98 404s in 90 days on old URLs from the previous site (`/m.catering.html`, `/restaurant.html`, `/store.html`, `/d.index.html`) | 301 each to its new page in `netlify.toml` | 1 h | Claude |
| 3.5 | Low | `/catering/quote`: hidden print logo has the wrong width and height (BP 73), footer h3 breaks heading order | Correct the dimensions; footer heading level | 15 min | Claude |
| 3.6 | Low | 2 dead outbound links: oakridgegc.com (`/catering/agawam-ma`), thebige.com Storrowton page (`/catering/west-springfield-ma`); 7 more that refused or timed out | Replace the 2; check the 7 in a browser | 30 min | Claude |
| 3.7 | Low | `http://www.` takes 2 hops to the apex (`https://www.` then apex) | One 301 rule | 10 min | Claude |
| 3.8 | Low | Board typos carried onto the site and `llms.txt` ("Cheesy Gritts", "Canolli") | Fix in the specials data; optional spell check in the intake | 15 min | Claude |
| 3.9 | Low | Schema reviewCount 1,130 is above Google's live count (about 1,100); blog Article lacks publisher | Lower the count, add publisher | 10 min | Claude |

Checks that pass: robots.txt and its sitemap line, `http://` and `www.` and `.html` and trailing-slash 301s in one hop, unknown URL 404, `llms.txt` 200 and current (all 10 posts, hours and contact match), IndexNow key file 200, HSTS preload, CSP, X-Frame-Options.

Raw output: scratchpad `s3/` (gsc.txt, crawl.txt, lh-*.json, links-results.json, imgsize.json, ga4.txt, ga4-funnel.txt).
Not checked: field Core Web Vitals (no PageSpeed key), the local pack (paid, planned for 2027-02-22).

## 4. Design and layout

**Verdict: clean, readable and consistent, but it looks like a template, and there is almost no food on it.** Two separate reads agree: the first was Claude's, from the code and screenshots of all 14 page types; the second was a fresh reviewer who saw the screenshots only. Every page opens on the same flat navy text band, then stacks of white cards with a red left rule. The only real photo on the home page is the chalkboard. The menu page is the best page on the site; the specials board photo is the most authentic thing on it.

Screenshots: 110 phone and desktop shots of the live site (phone 390 wide after a scroll pass; desktop 1440 full page) in scratchpad `s4/shots/`.

**Accessibility (axe-core, 14 page types, phone size):** 3 problems in all: the "today's specials" link on the archive header (red on navy, contrast 1.45 to 1), one inline FAQ link that is not underlined and barely differs from the text, and a heading-order slip in the quote page footer. Tap targets, alt text, link names and landmarks all pass. Keyboard focus is visible on every stop; there is no skip link (13 header stops before the content).

**AI-tells check** (Ian's list, ops issue 297): present: emoji icons (home info cards, About "In the news"); white cards with shadow and a red left rule on almost every block; rows of identical cards (catering twice, "How it works" 1-2-3, blog grid, home and contact FAQ grids); pills (town pills, event pills, FAQ chips); uppercase tracking on headings as well as nav and buttons; eyebrow labels (blog post header, town page spec labels); check-mark lists; stock or borrowed photos (blog thumbnails, town skylines, a menu scan as a post hero). Not present: default builder fonts (it uses Oswald and Merriweather), gradients and glows, neon accents. Partly: cream paper with a serif body, which suits a diner; keep the colour, cut the card chrome.

**Per page, what a diner meets:**
- **Home:** the first phone screen does show the hours, a View Menu button and (tiny, unlabeled) Call and Directions icons; the loudest button is DoorDash. Text-only hero, 3D emoji on the cards, hours shown three times, a large empty block beside the reviews on desktop.
- **Phone nav:** a bare list of 7 uppercase links; no Call, Directions or hours, no mark for the current page.
- **Menu:** very readable. Breakfast alone is about 8,000 px with no section jump once scrolled; filler descriptions on sides ("Toast: Choice of toast"); the dotted leader leaves a stub when a name wraps.
- **Specials:** the board photo is good. The typed list gives each item a giant card with a 32 to 40 px name, the price sometimes under and sometimes beside it, so 8 items take 2.5 screens. The page says "Today's Specials" over a board dated Dec 19 (the known issue 154 fallback).
- **Catering:** 7,357 px on a phone. Two screens of town pills before any food, two rows of identical checklist cards, a 1-2-3 card row, 9 accordions, a second full form, and no food photo. The catering hub reads as a near copy of `/catering`.
- **Quote builder:** home to a sent quote is 6 taps and 4 typed fields (good). The stepper wraps to 3 rows on a phone, each step heading shows a teal outline after a tap that looks like a bug, it asks for contact details before any price, and the step 1 copy says "pick any buffet below" when there is none below.
- **Town page:** opens on a Wikimedia skyline, not food; three chip styles on one page; dish tiles look tappable but are not. Reads as a search-engine page.
- **Blog:** thumbnails are town and arena photos, a scan of the paper menu three times and the same stock eggs photo twice; one post's hero is a crop of the menu scan. Every excerpt follows one formula.
- **About:** generic copy with no names, family photo or dates; lines run about 170 characters on desktop; the Best of Mass video, the strongest asset, sits at the bottom.
- **Contact:** the hours table spans 1,160 px on desktop; the phone number does not look tappable.
- **Footer:** about 1,000 px tall on a phone.

**Ranked changes** (impact on a diner, effort S/M/L, risk). Items marked M were built as mockups on draft PR [64](https://github.com/homegrowngrowthco/copperline-eatery-website/pull/64) (draft deploy: https://6b2c170979857c7816e7ad5a--copperlineeatery.netlify.app).

| # | Change | Impact | Effort | Risk | Who |
|---|---|---|---|---|---|
| 1 | M: Phone action bar (Call, Directions, Menu) and a calmer header (DoorDash as a secondary button, no email icon on phones) | High | S | Low | Claude |
| 2 | M: Home first screen: no emoji, flat info blocks, Call and Directions as real buttons, the board photo up top | High | M | Low | Claude |
| 3 | M: Specials as one compact list, price always beside the name, "This week's board, updated <date>" | High | S | Low | Claude |
| 4 | Real photos: food, trays, the room and the family, from the restaurant's own Facebook Page, on home, catering, blog cards and About; stop using the stock catering photo and menu scans | High | M | Low (photos are the gate) | Ian pulls, Dad okays, Claude places |
| 5 | M: Catering page order: quote button, plain lists, one-line "how it works", form, FAQ, town list lower down (every town link kept) | High | M | Medium (keep links and form names) | Claude |
| 6 | M: Phone nav drawer (Call, Directions, hours, current page) and quote builder polish (one-line "Step 2 of 5", no stray outline, copy fix) | Medium | S | Low | Claude |
| 7 | Menu: sticky section jump row on phones; drop filler descriptions on sides and drinks; fix the wrapped-name leader stub | Medium to high | M | Low | Claude |
| 8 | One heading style (title case for h2 and h3, uppercase only for nav and buttons); drop the eyebrow labels | Medium | S | Low | Claude |
| 9 | About in the family's own words (names, years, a photo), the video higher up; blog excerpts without the shared formula | Medium | M | Low | Ian and Dad write, Claude edits |
| 10 | Desktop line lengths (About 68 characters, contact hours 560 px), rebalance the home grid, a shorter phone footer | Low to medium | S | Low | Claude |
| 11 | Accessibility leftovers: archive header link colour, underline inline links, a skip link | Low | S | None | Claude |
| 12 | A branded email address in place of yahoo on the site | Low to medium | S | Low | waits on the Zoho inbox (known item) |

**Before and after** (live site left, draft PR 64 right; phone 390 wide):

| Page | Composite |
|---|---|
| Home, first screen | ![home 1](img/2026-12-23/home-1.png) |
| Home, second screen | ![home 2](img/2026-12-23/home-2.png) |
| Phone nav open | ![nav](img/2026-12-23/home-nav-1.png) |
| Specials | ![specials 1](img/2026-12-23/specials-1.png) |
| Specials, second screen | ![specials 2](img/2026-12-23/specials-2.png) |
| Menu, specials panel | ![menu specials](img/2026-12-23/menu-specials-1.png) |
| Catering, screens 1 to 3 | ![c1](img/2026-12-23/catering-1.png) ![c2](img/2026-12-23/catering-2.png) ![c3](img/2026-12-23/catering-3.png) |
| Catering, desktop | ![cd](img/2026-12-23/catering-desktop-1.png) |
| Quote builder, step 1 and step 2 | ![q1](img/2026-12-23/quote-1.png) ![q2](img/2026-12-23/quote-step2-1.png) |

**What the second fresh read of the after shots said** (screenshots only): the specials list is now "the best screen on the site", the phone nav is clean, the bottom bar is useful and never covers content. Still template-like: text-only navy heroes with no food (photos are the fix, item 4), centred body paragraphs, mixed heading case, the review carousel, the FAQ cards with a red left rule, a teal accent only on the quote steps. Faults it found in the first mockup round were fixed before this report (see PR 64 commits).

## Known items (already tracked, not new findings)

- (DAD) Google Business Profile session: website field to https, clear "accepts reservations", catering link and photos, menu editor; then Yelp, TripAdvisor and The Q website fields to https. Issue 361 row 1.
- (DAD) Directory claims: Apple Business Connect, Nextdoor, Bing Places. Issue 361 row 2.
- Professional inbox on copperlineeatery.com (Zoho), parked by Ian. Issue 361 row 4. The yahoo address on the site waits on it.
- (DAD) OpenAI business profile verification. Issue 361 row 8.
- Weekly specials fallback when no approval reply arrives (the "Today's Specials" board dated Dec 19 on Dec 23 is this). Issue 154.
- Paid local pack re-measure, planned for 2027-02-22 (`copperline-12wk-gate-2`).
