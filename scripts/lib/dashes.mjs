// The one dash rule for this site (op #1952, rule test E1 row 29): no em dash
// (U+2014) and no en dash (U+2013) in anything the site publishes, written as
// the character or as an HTML entity (&mdash; &ndash; &#8212; &#8211; and the
// hex forms). A plain hyphen (U+002D) is not a dash and is never flagged.
//
// Used by scripts/dash-scan.mjs (every page, the build's prebuild step) and by
// scripts/blog-gates.mjs (posts), so posts and pages follow the same rule.
// Written with \u escapes so this file carries no dash characters itself.

const DASH_SOURCE = '[\\u2013\\u2014]|&(?:mdash|ndash);|&#0*(?:8212|8211);|&#x0*(?:2014|2013);';

// Fresh regex per call, so a shared lastIndex never skips a hit.
export function dashRegex() {
  return new RegExp(DASH_SOURCE, 'gi');
}

export function hasDash(text) {
  return dashRegex().test(String(text ?? ''));
}

// Every hit in a text, as { line, col, match } (1-based).
export function findDashes(text) {
  const hits = [];
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((line, i) => {
      const re = dashRegex();
      let m;
      while ((m = re.exec(line)) !== null) hits.push({ line: i + 1, col: m.index + 1, match: m[0] });
    });
  return hits;
}

export function describeDash(match) {
  if (match === '—') return 'em dash';
  if (match === '–') return 'en dash';
  return `entity ${match}`;
}
