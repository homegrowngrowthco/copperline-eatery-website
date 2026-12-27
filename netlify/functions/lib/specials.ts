import Anthropic from '@anthropic-ai/sdk';
import { getStore } from '@netlify/blobs';
import { Octokit } from '@octokit/rest';
import { imageSize } from 'image-size';

export const VISION_MODEL = 'claude-sonnet-4-6';
export const PENDING_STORE = 'pending-specials';
export const SPECIALS_BOARD_STORE = 'specials-boards';
export const SPECIALS_DATA_PATH = 'src/data/specials.json';
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type AllowedImageType = (typeof ALLOWED_IMAGE_TYPES)[number];
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// How long a board waits for its YES before inbound-email purges it. Was 24
// hours: on 2026-12-12 a board sent through the web form at 6 a.m. got no YES
// that day, so any reply after Sunday morning would have found it purged and
// the board would have been lost (op #1934). Seven days covers a Saturday board
// through the next Saturday, the same window the Facebook poster uses.
export const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const CREDIT_NAME_MAX = 40;
const CREDIT_FROM_MAX = 60;

export interface Special {
  name: string;
  description: string | null;
  price: string | null;
}

export interface Credit {
  name: string;
  from?: string;
}

export interface BoardPhoto {
  key: string;
  contentType: string;
  // Measured at publish time (storeBoardPhoto()) with image-size; absent for
  // boards published before 2026-09-24 or when measuring failed. The Netlify
  // Image CDN honors EXIF rotation, so these are already swapped for a
  // rotated (orientation 5-8) photo to match what the page actually shows.
  width?: number;
  height?: number;
}

export interface HistoryEntry {
  date: string; // YYYY-MM-DD
  board?: BoardPhoto;
  credit?: Credit | null;
  specials: Special[];
}

export interface SpecialsFile {
  updatedAt: string;
  board?: BoardPhoto;
  credit?: Credit | null;
  source?: 'customer' | 'staff';
  specials: Special[];
  history?: HistoryEntry[];
}

export const MAX_HISTORY = 52;

export interface ExtractionResult {
  confidence: number; // 0–100
  specials: Special[];
}

export interface CorrectionResult {
  specials: Special[];
  // undefined = the response didn't mention credit at all; the caller should
  // preserve whatever credit was already set rather than treating this as "remove".
  credit: Credit | null | undefined;
}

const VISION_PROMPT =
  'Analyze this restaurant specials board photo. Extract all specials. Return ONLY valid JSON (no markdown fences, no commentary):\n' +
  '{ "confidence": number, "specials": [ { "name": string, "description": string | null, "price": string | null } ] }\n' +
  'confidence 0-100: rate image clarity (in focus?), text readability, and whether this clearly shows a restaurant specials board. Use 90+ only when everything is clearly legible. If a field is not visible, use null.';

export async function extractSpecialsFromImage(opts: {
  content: string;
  contentType: string;
  apiKey: string;
}): Promise<ExtractionResult> {
  const anthropic = new Anthropic({ apiKey: opts.apiKey });
  const response = await anthropic.messages.create({
    model: VISION_MODEL,
    max_tokens: 1024,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: opts.contentType as AllowedImageType,
              data: opts.content,
            },
          },
          { type: 'text', text: VISION_PROMPT },
        ],
      },
    ],
  });

  const textBlock = response.content.find((c) => c.type === 'text');
  if (!textBlock || textBlock.type !== 'text') throw new Error('Vision response had no text block');
  return parseExtractionResult(textBlock.text);
}

// Board text is published to src/data/specials.json, and the build's dash scan
// (scripts/dash-scan.mjs, op #1952) fails on an em or en dash there, which would
// leave a YES-approved board unpublished. So every extracted or corrected item
// is cleaned here, before the reviewer sees it: a dash between two numbers
// becomes " to " ("$9" dash "$12" = "$9 to $12"), any other dash a comma.
const DASH = '(?:[\\u2013\\u2014]|&(?:mdash|ndash);|&#0*(?:8212|8211);|&#x0*(?:2014|2013);)';
const RANGE_DASH_RE = new RegExp(`(\\d)\\s*${DASH}\\s*(?=\\$?\\d)`, 'gi');
const OTHER_DASH_RE = new RegExp(`\\s*${DASH}\\s*`, 'gi');
export function cleanDashes(s: string): string {
  return s
    .replace(RANGE_DASH_RE, '$1 to ')
    .replace(OTHER_DASH_RE, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();
}

function parseSpecialsArray(raw: unknown): Special[] {
  if (!Array.isArray(raw)) throw new Error('Response missing "specials" array');
  return (raw as unknown[])
    .filter((s): s is { name: unknown; description?: unknown; price?: unknown } => {
      return (
        !!s &&
        typeof s === 'object' &&
        typeof (s as { name: unknown }).name === 'string' &&
        !!(s as { name: string }).name.trim()
      );
    })
    .map((s) => ({
      name: cleanDashes(String(s.name)),
      description: s.description ? cleanDashes(String(s.description)) || null : null,
      price: s.price ? cleanDashes(String(s.price)) || null : null,
    }))
    .filter((s) => !!s.name);
}

export function parseExtractionResult(text: string): ExtractionResult {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`No JSON in response: ${text.slice(0, 200)}`);

  let parsed: { confidence?: unknown; specials?: unknown };
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch (e) {
    throw new Error(`Invalid JSON: ${(e as Error).message}`);
  }

  const confidence =
    typeof parsed.confidence === 'number'
      ? Math.min(100, Math.max(0, Math.round(parsed.confidence)))
      : 50;

  return { confidence, specials: parseSpecialsArray(parsed.specials) };
}

// Corrections responses can also carry an updated (or preserved) credit, so
// this has its own parser rather than overloading parseExtractionResult.
export function parseCorrectionResult(text: string): CorrectionResult {
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`No JSON in response: ${text.slice(0, 200)}`);

  let parsed: { specials?: unknown; credit?: unknown };
  try {
    parsed = JSON.parse(jsonMatch[0]);
  } catch (e) {
    throw new Error(`Invalid JSON: ${(e as Error).message}`);
  }

  const specials = parseSpecialsArray(parsed.specials);

  let credit: Credit | null | undefined;
  if ('credit' in parsed) {
    if (parsed.credit === null) {
      credit = null;
    } else if (parsed.credit && typeof parsed.credit === 'object') {
      const c = parsed.credit as { name?: unknown; from?: unknown };
      credit = sanitizeCredit(
        typeof c.name === 'string' ? c.name : null,
        typeof c.from === 'string' ? c.from : null,
      );
    }
  }

  return { specials, credit };
}

// Reviewed before publish either way (web form: human reviewer email; email
// corrections: passes through the same YES-gate), but this strips anything
// that could break rendering or violate the no-dashes content rule regardless
// of who typed it. Returns null when the name is empty after cleaning — the
// caller must render no credit line at all in that case (never a placeholder).
export function sanitizeCredit(
  rawName: string | null | undefined,
  rawFrom: string | null | undefined,
): Credit | null {
  const clean = (s: string, max: number): string =>
    s
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\S+@\S+\.\S+/g, '')
      .replace(/[<>]/g, '')
      .replace(/[–—]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max);

  const name = clean(rawName || '', CREDIT_NAME_MAX);
  if (!name) return null;
  const from = clean(rawFrom || '', CREDIT_FROM_MAX);
  return from ? { name, from } : { name };
}

export function formatCredit(credit: Credit | null | undefined): string | null {
  if (!credit || !credit.name) return null;
  return credit.from ? `${credit.name} from ${credit.from}` : credit.name;
}

// Content type for a stored board photo: the metadata storeBoardPhoto() wrote,
// else the key's extension (a photo stored by hand with `netlify blobs:set`
// carries no metadata, op #1934), else octet-stream.
export function boardContentType(key: string, metadataType: string | undefined): string {
  if (metadataType) return metadataType;
  const ext = (key.split('.').pop() || '').toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'application/octet-stream';
}

function boardImageExtension(contentType: string): string {
  switch (contentType) {
    case 'image/png':
      return 'png';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    default:
      return 'jpg';
  }
}

// Stores the submitted board photo so it survives past the pending-batch TTL
// and can be served publicly by netlify/functions/specials-board.ts. Keys are
// dated + batch-scoped so they're unique and never need to be overwritten.
// EXIF orientations 5-8 rotate the image 90/270 degrees; the Netlify Image
// CDN reads and honors that tag, so the width/height we persist need to
// match the rotated (as-displayed) image, not the raw pixel grid.
const EXIF_ROTATED_ORIENTATIONS = new Set([5, 6, 7, 8]);

export async function storeBoardPhoto(opts: {
  batchId: string;
  content: string; // base64
  contentType: string;
}): Promise<BoardPhoto> {
  const date = new Date().toISOString().slice(0, 10);
  const key = `${date}-${opts.batchId}.${boardImageExtension(opts.contentType)}`;
  const bytes = Buffer.from(opts.content, 'base64');
  // Store.set() wants a real ArrayBuffer, not a Node Buffer; slice out just
  // this Buffer's view (its backing buffer may be a larger shared pool).
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const store = getStore(SPECIALS_BOARD_STORE);
  await store.set(key, arrayBuffer, { metadata: { contentType: opts.contentType } });

  let width: number | undefined;
  let height: number | undefined;
  try {
    const size = imageSize(bytes);
    width = size.width;
    height = size.height;
    if (size.orientation && EXIF_ROTATED_ORIENTATIONS.has(size.orientation)) {
      [width, height] = [height, width];
    }
  } catch (e) {
    // The board still needs to publish without dimensions; the page falls
    // back to the aspect-ratio CSS for a board with no width/height.
    console.error('storeBoardPhoto: image-size measurement failed', e);
    width = undefined;
    height = undefined;
  }

  const photo: BoardPhoto = { key, contentType: opts.contentType };
  if (width && height) {
    photo.width = width;
    photo.height = height;
  }
  return photo;
}

export interface PublishOptions {
  specials: Special[];
  board?: BoardPhoto;
  credit?: Credit | null;
  source?: 'customer' | 'staff';
  // When the board photo was sent in (the pending batch's createdAt). A YES
  // that comes days later still dates the board to the day it went up, so the
  // page, the archive and the Facebook caption and ISO week agree with the
  // board on the wall. Absent (staff auto-publish) = now.
  submittedAt?: string;
}

// The updatedAt to stamp on a publish: the submit time when it is a valid
// past time inside the pending window and not older than the board it
// replaces; otherwise now. Never older than the current board, so a late YES
// on an old batch can never put an earlier date on top of a newer board.
export function publishedAt(
  submittedAt: string | undefined,
  previousUpdatedAt: string | undefined,
  now: Date = new Date(),
): string {
  const nowIso = now.toISOString();
  if (!submittedAt) return nowIso;
  const t = new Date(submittedAt).getTime();
  if (Number.isNaN(t)) return nowIso;
  if (t > now.getTime()) return nowIso;
  if (now.getTime() - t > PENDING_TTL_MS) return nowIso;
  const prev = previousUpdatedAt ? new Date(previousUpdatedAt).getTime() : NaN;
  if (!Number.isNaN(prev) && t <= prev) return nowIso;
  return new Date(t).toISOString();
}

// Turns the outgoing (about-to-be-replaced) specials.json into a history
// entry, provided it actually had specials on it (an empty/malformed prior
// file archives to nothing rather than polluting history with a blank week).
function archiveEntry(previous: SpecialsFile | undefined): HistoryEntry | null {
  if (!previous || !previous.updatedAt || !previous.specials || previous.specials.length === 0) return null;
  const entry: HistoryEntry = { date: previous.updatedAt.slice(0, 10), specials: previous.specials };
  if (previous.board) entry.board = previous.board;
  if (previous.credit !== undefined) entry.credit = previous.credit;
  return entry;
}

function repoTarget(): { octokit: Octokit; owner: string; repo: string; branch: string } {
  const token = process.env.GITHUB_TOKEN;
  const repoEnv = process.env.GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || 'master';
  if (!token || !repoEnv) throw new Error('GITHUB_TOKEN or GITHUB_REPO not set');

  const [owner, repo] = repoEnv.split('/');
  if (!owner || !repo) throw new Error(`GITHUB_REPO must be "owner/repo", got: ${repoEnv}`);
  return { octokit: new Octokit({ auth: token }), owner, repo, branch };
}

// The date on the board that is on the site now (undefined = no readable board).
// Read only: the approve link and the reminder use it to leave a board alone
// once a newer one is up.
export async function readLiveUpdatedAt(): Promise<string | undefined> {
  const { octokit, owner, repo, branch } = repoTarget();
  try {
    const { data } = await octokit.repos.getContent({ owner, repo, path: SPECIALS_DATA_PATH, ref: branch });
    if (Array.isArray(data) || !('content' in data) || typeof data.content !== 'string') return undefined;
    return (JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')) as SpecialsFile).updatedAt;
  } catch (e) {
    if ((e as { status?: number }).status === 404 || e instanceof SyntaxError) return undefined;
    throw e;
  }
}

// Shared by both intake functions so the published JSON shape can't drift
// between the email and web paths. New fields are all optional, so a
// pre-existing specials.json (no board/credit/source/history) still parses
// and renders exactly as before.
export async function commitSpecialsToRepo(opts: PublishOptions): Promise<void> {
  const { octokit, owner, repo, branch } = repoTarget();

  let sha: string | undefined;
  let previous: SpecialsFile | undefined;
  try {
    const { data } = await octokit.repos.getContent({ owner, repo, path: SPECIALS_DATA_PATH, ref: branch });
    if (!Array.isArray(data) && 'sha' in data) {
      sha = data.sha;
      if ('content' in data && typeof data.content === 'string') {
        try {
          previous = JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')) as SpecialsFile;
        } catch {
          previous = undefined; // unparseable prior file; publish still proceeds, just without archiving it
        }
      }
    }
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status !== 404) throw e;
  }

  const archived = archiveEntry(previous);
  const priorHistory = previous?.history ?? [];
  const history = archived
    ? [archived, ...priorHistory.filter((h) => h.date !== archived.date)].slice(0, MAX_HISTORY)
    : priorHistory;

  const payload: SpecialsFile = {
    updatedAt: publishedAt(opts.submittedAt, previous?.updatedAt),
    specials: opts.specials,
  };
  if (opts.board) payload.board = opts.board;
  if (opts.credit) payload.credit = opts.credit;
  if (opts.source) payload.source = opts.source;
  if (history.length > 0) payload.history = history;

  const content = Buffer.from(JSON.stringify(payload, null, 2) + '\n').toString('base64');

  await octokit.repos.createOrUpdateFileContents({
    owner,
    repo,
    path: SPECIALS_DATA_PATH,
    branch,
    sha,
    message: `chore(specials): update daily specials (${opts.specials.length} items)`,
    content,
  });
}
