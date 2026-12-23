#!/usr/bin/env node
// Deterministic safety gates for the weekly local-post engine (Tier B, see
// AUDIT-GROWTH-2026-08-29.md section 2.2). These are checks, not a prompt
// rule, because the generator is an LLM and prompt rules get ignored under
// pressure (see memory feedback_deterministic_sanitizer_over_prompt).
//
// HARD gates fail the run (CI blocks the PR): missing frontmatter, an em/en
// dash, an image that does not exist, a dishRef not in menuData.json, or a
// phone number that is not the restaurant's real one.
// SOFT gates only warn (a human still reviews every post before merge,
// per Q4's no-auto-merge decision): dollar amounts that do not match a known
// menu price, and testimonial-style phrasing the script cannot source.
//
// Usage: node scripts/blog-gates.mjs [file.md ...]  (defaults to every post
// in src/content/blog/).

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import {
  BANNED_PHRASES,
  findContrastPatterns,
  findUnsourcedClaims,
  CONTRAST_PATTERN_HARD_LIMIT,
  TITLE_MAX_CHARS,
  DESCRIPTION_MIN_CHARS,
  DESCRIPTION_MAX_CHARS,
} from './lib/content-rules.mjs';
import { hasDash } from './lib/dashes.mjs';
import { hoursBlock, dinerMinutes } from './lib/hours-block.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DINER_MINUTES = dinerMinutes(resolve(repoRoot, 'src/data/restaurant.ts'));
const BLOG_DIR = resolve(repoRoot, 'src/content/blog');
const CANONICAL_PHONE_DIGITS = '4135948332';
const CANONICAL_STREET = '409 Broadway';
const REQUIRED_FIELDS = ['title', 'description', 'pubDate', 'image', 'imageAlt'];
// Known-stale scanned menu photos: $1/package cheaper than the real
// menuData.json catering prices as of 2026-08-31. Never usable until re-shot.
const STALE_IMAGES = new Set(['/catering-menu-1.jpg', '/catering-menu-2.jpg']);
// Posts dated on or after this get the redesign rules (op #1549).
const REDESIGN_RULES_FROM = new Date('2026-11-09T00:00:00Z');
// Ian, 2026-11-20 (claude-projects-ops #223): event posts show the event.
const EVENT_PHOTO_RULE_FROM = new Date('2026-11-30T00:00:00Z');
const OWN_IMAGES = /^\/(breakfast-menu|lunch-menu|catering-breakfast|catering-menu|logo|about-video-poster)[\w.-]*$|^\/specials-board\//;

function loadMenuItems() {
  const data = JSON.parse(readFileSync(resolve(repoRoot, 'src/data/menuData.json'), 'utf8'));
  const items = [];
  for (const section of data.sections) {
    for (const item of section.items) items.push(item);
  }
  return items;
}

function checkPost(filePath, menuItems) {
  const errors = [];
  const warnings = [];
  const raw = readFileSync(filePath, 'utf8');
  const { data: fm, content: body } = matter(raw);
  const fileLabel = basename(filePath);

  for (const field of REQUIRED_FIELDS) {
    if (fm[field] === undefined || fm[field] === null || fm[field] === '') {
      errors.push(`${fileLabel}: missing required frontmatter field "${field}"`);
    }
  }

  // The same rule as the whole-site build scan (scripts/lib/dashes.mjs,
  // scripts/dash-scan.mjs): the characters and their HTML entities.
  if (hasDash(raw)) {
    errors.push(`${fileLabel}: contains an em or en dash (house rule: commas/periods/parens only)`);
  }

  // Added 2026-09-24 (AUDIT-SEO-2026-09-24.md section 6, fix 3) after the
  // generator shipped an 86-char <title> with no gate to catch it. The
  // rendered <title> appends " | The Copperline Eatery" (24 chars) unless
  // that would exceed 65, so the frontmatter title itself is capped here.
  // The number lives in content-rules.mjs (TITLE_MAX_CHARS) since 2026-10-01
  // so the generator's prompt and retry step use the same cap.
  if (typeof fm.title === 'string' && fm.title.length > TITLE_MAX_CHARS) {
    errors.push(`${fileLabel}: title is ${fm.title.length} chars, over the ${TITLE_MAX_CHARS}-char limit`);
  }
  // Description mirrors scripts/seo-crawl.mjs's 60-170 lint, tightened to
  // 60-160 to leave headroom before Google's own truncation point. Kept as a
  // SOFT warning, not a hard fail: two live posts (brunch-mimosas-chicopee at
  // 162, homemade-hash-story at 167) predate this gate and are out of scope
  // for this PR (out-of-scope edit per the audit-fix prompt), so a hard fail
  // here would permanently red the "no code changes" build. Revisit as a hard
  // gate once those two are rewritten.
  if (
    typeof fm.description === 'string' &&
    (fm.description.length < DESCRIPTION_MIN_CHARS || fm.description.length > DESCRIPTION_MAX_CHARS)
  ) {
    warnings.push(
      `${fileLabel}: description is ${fm.description.length} chars, outside the ${DESCRIPTION_MIN_CHARS}-${DESCRIPTION_MAX_CHARS} range`,
    );
  }

  if (typeof fm.image === 'string') {
    if (STALE_IMAGES.has(fm.image)) {
      errors.push(`${fileLabel}: image "${fm.image}" is a known-stale price sheet, do not use until it's re-shot`);
    } else if (fm.image.startsWith('/specials-board/')) {
      if (!/^\/specials-board\/\d{4}-\d{2}-\d{2}-[\w-]+\.\w+$/.test(fm.image)) {
        errors.push(`${fileLabel}: image "${fm.image}" does not look like a real specials-board key`);
      }
    } else if (fm.image.startsWith('/')) {
      if (!existsSync(resolve(repoRoot, 'public', fm.image.slice(1)))) {
        errors.push(`${fileLabel}: image "${fm.image}" does not exist in public/`);
      }
    } else {
      errors.push(`${fileLabel}: image "${fm.image}" must be a site-root absolute path (starts with "/")`);
    }
    // Ian, 2026-11-20 (op #1715): a photo that is not Copperline's own carries
    // its license credit, and a local-event post shows the event, not the menu.
    if (/^\/(blog|towns)\//.test(fm.image) && !(fm.imageCredit && fm.imageCreditUrl)) {
      errors.push(`${fileLabel}: image "${fm.image}" is a third-party photo and needs imageCredit and imageCreditUrl`);
    }
    const postDate = fm.pubDate ? new Date(fm.pubDate) : null;
    if (fm.kind === 'local-event' && postDate && postDate >= EVENT_PHOTO_RULE_FROM && OWN_IMAGES.test(fm.image)) {
      errors.push(`${fileLabel}: local-event post uses Copperline's own image "${fm.image}"; use a photo of the event or venue (public/blog/, with a credit)`);
    }
  }

  const menuNames = new Set(menuItems.map((i) => i.name.toLowerCase()));
  for (const dish of fm.dishRefs ?? []) {
    if (!menuNames.has(String(dish).toLowerCase())) {
      errors.push(`${fileLabel}: dishRefs entry "${dish}" not found in menuData.json`);
    }
  }

  const phoneMatches = body.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? [];
  for (const m of phoneMatches) {
    const digits = m.replace(/\D/g, '');
    if (digits.length === 10 && digits !== CANONICAL_PHONE_DIGITS) {
      errors.push(`${fileLabel}: phone number "${m}" does not match the restaurant's real number`);
    }
  }

  const streetMatches = body.match(/\b\d{1,5}\s+[A-Za-z][A-Za-z\s]{2,25}\b(?:Street|St\.?|Ave\.?|Avenue|Road|Rd\.?|Broadway|Blvd\.?|Boulevard|Drive|Dr\.?)\b/g) ?? [];
  for (const m of streetMatches) {
    if (!m.toLowerCase().startsWith(CANONICAL_STREET.toLowerCase())) {
      warnings.push(`${fileLabel}: possible address "${m}" does not match "${CANONICAL_STREET}" (verify by hand)`);
    }
  }

  const menuPriceStrings = new Set(menuItems.filter((i) => i.price).map((i) => `$${i.price}`));
  const dollarMatches = body.match(/\$\d{1,4}(?:\.\d{2})?/g) ?? [];
  for (const m of dollarMatches) {
    if (!menuPriceStrings.has(m)) {
      warnings.push(`${fileLabel}: dollar amount "${m}" is not a literal menu price (fine if it's a computed total or estimate; verify by hand)`);
    }
  }

  const testimonialPhrases = [
    'customers say',
    'our guests love',
    'reviews show',
    'according to our customers',
    'one customer said',
    'guests tell us',
    'people rave about',
  ];
  const lowerBody = body.toLowerCase();
  for (const phrase of testimonialPhrases) {
    if (lowerBody.includes(phrase)) {
      warnings.push(`${fileLabel}: contains unsourceable testimonial-style phrasing ("${phrase}"); verify or cut`);
    }
  }

  for (const phrase of BANNED_PHRASES) {
    if (lowerBody.includes(phrase)) {
      warnings.push(`${fileLabel}: contains a generated-content tell ("${phrase}"); the humanize pass should have caught this, edit it out`);
    }
  }

  // Added 2026-09-06 after Ian rejected the first three posts as AI-sounding
  // and factually wrong. Contrast constructions ("X, not Y" / "rather than")
  // were the dominant tell; one is tolerated, three or more is a hard fail.
  const contrastHits = findContrastPatterns(body);
  if (contrastHits.length >= CONTRAST_PATTERN_HARD_LIMIT) {
    errors.push(`${fileLabel}: ${contrastHits.length} contrast constructions (limit ${CONTRAST_PATTERN_HARD_LIMIT - 1}): ${contrastHits.map((h) => JSON.stringify(h)).join(', ')}`);
  } else if (contrastHits.length > 0) {
    warnings.push(`${fileLabel}: contrast construction ${contrastHits.map((h) => JSON.stringify(h)).join(', ')}; fine once, cut if it reads like a pattern`);
  }

  // Claims no grounding source (menuData.json, restaurant.ts) can back.
  // Dish history, cooking method, and crowd claims fail hard; sensory and
  // setting words warn so a reviewer reads the sentence.
  const unsourced = findUnsourcedClaims(body);
  for (const w of unsourced.hard) {
    errors.push(`${fileLabel}: "${w}" is a claim no grounding source states (dish history, cooking method, or what customers do); cut it`);
  }
  for (const w of unsourced.soft) {
    warnings.push(`${fileLabel}: "${w}" describes something no grounding source states (taste, texture, the room); verify against menuData or cut`);
  }

  // Blog redesign rules (op #1549, Ian 2026-11-08: "don't add fluff just to
  // check an SEO/AEO box"). Only for posts dated on or after the redesign,
  // so the four legacy posts (which all end on an hours block) still pass.
  const pubDate = fm.pubDate ? new Date(fm.pubDate) : null;
  if (pubDate && pubDate >= REDESIGN_RULES_FROM) {
    // op #1986: counts the diner's own hours; an event post's own times only warn (scripts/lib/hours-block.mjs).
    const hb = hoursBlock(body, { diner: DINER_MINUTES, isEvent: fm.kind === 'local-event' });
    if (hb.error) errors.push(`${fileLabel}: ${hb.error}`);
    if (hb.warning) warnings.push(`${fileLabel}: ${hb.warning}`);
    const streetCount = (body.match(/409 Broadway/gi) ?? []).length;
    if (streetCount > 1) errors.push(`${fileLabel}: the street address appears ${streetCount} times (max 1)`);
    const phoneCount = phoneMatches.filter((m) => m.replace(/\D/g, '') === CANONICAL_PHONE_DIGITS).length;
    if (phoneCount > 1) errors.push(`${fileLabel}: the phone number appears ${phoneCount} times (max 1)`);
    const words = body.trim().split(/\s+/).length;
    if (words > 600) errors.push(`${fileLabel}: ${words} words, over the 600-word cap (length follows the content; cut filler)`);
    const fillerHeadings = body.match(/^#{2,3}\s*(?:find us|visit us|before you come|our hours|hours|location)\s*$/gim) ?? [];
    for (const h of fillerHeadings) errors.push(`${fileLabel}: filler section heading "${h.trim()}"`);
  }

  return { errors, warnings };
}

const args = process.argv.slice(2);
const files = args.length > 0
  ? args.map((f) => resolve(repoRoot, f))
  : existsSync(BLOG_DIR)
    ? readdirSync(BLOG_DIR).filter((f) => f.endsWith('.md')).map((f) => resolve(BLOG_DIR, f))
    : [];

if (files.length === 0) {
  console.log('blog-gates: no posts to check.');
  process.exit(0);
}

const menuItems = loadMenuItems();
let failed = false;
for (const file of files) {
  const { errors, warnings } = checkPost(file, menuItems);
  for (const e of errors) {
    console.error(`FAIL: ${e}`);
    failed = true;
  }
  for (const w of warnings) {
    console.warn(`warn: ${w}`);
  }
  if (errors.length === 0) console.log(`ok: ${basename(file)} passed all hard gates`);
}

process.exit(failed ? 1 : 0);
