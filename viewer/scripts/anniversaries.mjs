/* Distinguish "Nth year" / N年目 (currently in year N) from an Nth
   anniversary / N years completed. Machine summaries often turn an
   anniversary-style "fifth year" reflection into "celebrates 5th anniversary",
   which is factually a year early. */

const ORDINAL = '(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\\d+(?:st|nd|rd|th))'
const SOURCE_YEAR_EN_RE = new RegExp(
  `(?:\\bin\\s+(?:(?:her|his|their|my|the)\\s+)?${ORDINAL}\\s+year\\b|\\b${ORDINAL}\\s+year\\s+(?:since|with|as|of|at|in)\\b|\\b(?:enters?|enter|entering|marks?|marking)\\s+(?:(?:her|his|their|my)\\s+)?${ORDINAL}\\s+year\\b)`,
  'i',
)
const SOURCE_YEAR_JP_RE = /(\d+)\s*年目/
const ANNIVERSARY_RE = /\banniversary\b|周年/i
const ORDINAL_YEAR_RE = new RegExp(`\\b${ORDINAL}\\s+year\\b`, 'i')
/* Age compounds like "19-year-olds" are not completed-years claims; don't
   let the cardinal-years heuristic fire on them when the source mentions an
   Nth-year reflection elsewhere. */
const CARDINAL_YEARS_RE =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)[\s-]+years?\b(?![\s-]*olds?\b)/i
const CELEBRATE_YEARS_RE =
  /\b(?:celebrates?|celebrating|marks?|marking|commemorat(?:es?|ing))\b[^.\n]{0,60}\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)[\s-]+years?\b(?![\s-]*olds?\b)/i

/** Return an error message when output turns a "in the Nth year" source into
 *  an Nth anniversary / N-years-completed claim; null when acceptable. */
export function yearOrdinalError(outputText, sourceText) {
  const src = String(sourceText ?? '')
  const out = String(outputText ?? '')
  if (!src || !out) return null
  if (ANNIVERSARY_RE.test(src)) return null
  const hit = src.match(SOURCE_YEAR_EN_RE) || src.match(SOURCE_YEAR_JP_RE)
  if (!hit) return null
  const label = hit[0]
  if (ANNIVERSARY_RE.test(out)) {
    return `source says "${label}", not an anniversary; describe being in that Nth year without calling it an anniversary`
  }
  if (CELEBRATE_YEARS_RE.test(out) || (CARDINAL_YEARS_RE.test(out) && !ORDINAL_YEAR_RE.test(out))) {
    return `source says "${label}", not completed years; keep the Nth-year phrasing instead of saying N years`
  }
  return null
}
