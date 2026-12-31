/* Gemma/llama.cpp filler for the routed EN index (docs/search-db.md §3.2/§7.1).

   The server-side sibling of tools/gemma-translate.py: same instructions, same
   name glossary, same guards, but one item at a time, inline in the index build,
   against a local llama.cpp `server` sidecar (an E2B/E4B QAT GGUF — see
   docker-compose's `translate` service). Used when TRANSLATE_URL is set;
   otherwise the build keeps the FuguMT filler.

   Why a sidecar and not transformers.js: the E-tier GGUFs are ~20x faster in
   llama.cpp than the same weights through transformers (search-db.md §3.2), and
   `--sleep-idle-seconds` lets the model leave GPU memory between builds, so the
   service costs nothing while idle.

   Guards, all measured in the off-box client (§7.1) and kept identical here:
   - line-count leak guard: with the ±N message window the model occasionally
     translates the context too; retry on the target alone.
   - `%%%` placeholder: retry once, then restore an unambiguous leading/trailing
     token, else fail (the row stays untranslated for the next build).
   - untranslated echo: llama.cpp at temperature 0 is not bit-deterministic
     across slots and can echo the user turn; reject mostly-Japanese output.
   - member names: the prompt carries the same-site glossary; if a name in the
     source is not romanized as expected, retry once with the source
     pre-romanized.
   - long posts: the sidecar's per-slot context is 8 k tokens, so a post longer
     than TRANSLATE_MAX_CHARS is translated in sentence-boundary parts (title on
     the first) and joined — the one place this client diverges from the off-box
     tool, which had a 16 k slot.

   Prompts are asserted against tools/gemma-translate.py by
   translate-llm.test.mjs, so the two cannot drift silently. */
import { buildNameForms, missingNames, romanizeNames } from './names.mjs'
import { findSongSpans, missingSongTitles, romanizeDetectedSongs, songGlossary } from './songs.mjs'
import {
  SHOW_TITLES,
  canonicalizeShowTitles,
  findShowSpans,
  missingShowTitles,
  romanizeDetectedShows,
  showGlossary,
} from './shows.mjs'

export const INSTR_POST =
  'Translate the following Japanese idol blog post into natural English. ' +
  'Translate the title first, then a blank line, then the body — without any ' +
  "labels like 'Title:'. Use a member name only if it already appears in the " +
  "post; never add a name that isn't there. Keep member names romanized, " +
  'keep emoji and kaomoji as-is, keep the casual tone and the line breaks. ' +
  'Output only the translation.'

export const INSTR_MSG =
  'Translate ONE message from a Japanese idol fan-message app into natural ' +
  'English. Anything above the --- line is other messages from the same ' +
  'conversation: reference material only, do not translate it, use it solely ' +
  'to work out what the target message refers to. Translate only the message ' +
  'after the --- line. Use a member name only if it already appears in the ' +
  "target message or the context; never add a name that isn't there, and " +
  'translate implicit subjects naturally (I/we/they) without naming anyone. ' +
  'Keep member names romanized, keep emoji and kaomoji as-is, keep %%% ' +
  "exactly as-is (it is the reader's name), keep the casual tone and the " +
  'line breaks. Output only the translation.'

const PLACEHOLDER_RE = /[%％]{3}/
export const hasPlaceholder = (text) => PLACEHOLDER_RE.test(text || '')

/** Restore one unambiguous leading/trailing %%% the model dropped, or null. */
export function repairPlaceholder(src, en) {
  if (!hasPlaceholder(src) || hasPlaceholder(en)) return en
  const matches = String(src).match(new RegExp(PLACEHOLDER_RE.source, 'g')) ?? []
  if (matches.length !== 1) return null
  const token = matches[0]
  const s = String(src).trim()
  const e = String(en).trim()
  if (s.startsWith(token)) return `${token} ${e}`
  if (s.endsWith(token)) return `${e} ${token}`
  return null
}

const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/
// real Japanese letters (kana + ideographs) — punctuation-only kaomoji such as
// "(՞˶･֊･˶՞)" have nothing to translate; halfwidth katakana words like
// "ｳﾏｰ" / "ｸﾋﾞｶﾞﾅｲ" do.
const JAPANESE_RE = /[\u3041-\u3096\u30a1-\u30fa\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9d]/

/** Does the source contain anything a Japanese→English translator should act on? */
export function hasTranslatableJapanese(text) {
  return JAPANESE_RE.test(String(text ?? ''))
}

/** Mostly-Japanese output = the model echoed the source instead of translating. */
export function looksUntranslated(en, src) {
  if (!en || !hasTranslatableJapanese(src)) return false
  if (String(en).trim() === String(src ?? '').trim()) return true
  const chars = [...String(en)].filter((c) => !/\s/.test(c))
  if (!chars.length) return true
  return chars.filter((c) => CJK_RE.test(c)).length / chars.length > 0.35
}

/** A completion for a source with no Japanese text that is not just the source
    passed through — e.g. E4B invented a Japanese message and its English
    translation for a bare Kouhaku URL (production msg 菅原_咲月/183503). */
export function looksInvented(en, src) {
  const s = String(src ?? '').trim()
  if (!s || hasTranslatableJapanese(s)) return false
  return String(en ?? '').trim() !== s
}

const THINKING_RE =
  /(the user wants me to|target translation|drafting the translation|^\s*analysis:|^\s*source (message|text):|let me (translate|break))/im

/** A completion that is the model's reasoning trace instead of a translation.
    Seen whenever the template's thinking mode is on (llama-server's --jinja
    enables it and --reasoning-budget does not switch it off for gemma-4 E):
    English prose defeats the CJK-ratio check, so the opening is checked
    explicitly. The request also sends enable_thinking:false — this is the net. */
export function looksLikeThinking(en) {
  return THINKING_RE.test(String(en ?? '').slice(0, 600))
}

const nonBlank = (s) => String(s ?? '').split('\n').filter((l) => l.trim()).length
const ECHOED_SEPARATOR_RE = /^\s*-{3,}\s*$/m

/** An echoed `---` prompt delimiter is never a valid translation, even when
    no context window was sent (the 183503 URL hallucination carried one
    through the no-context path). */
export function hasEchoedSeparator(en) {
  return ECHOED_SEPARATOR_RE.test(String(en ?? ''))
}

/** The window's failure mode: the model translated the context along with it.
    The line-count test allows one extra line (Gemma legitimately splits long
    sentences), which is exactly why the *other* shape of a leak slips through:
    the model answers with the prompt's own `---` separator plus a neighbour's
    sentence, adding one line. Measured on 19 production messages (E35): 2/19
    E2B rows carried `---` and a neighbour's sentence and passed this check;
    E4B 0/19. So an echoed separator is a leak on its own. */
export function looksLeaked(en, src) {
  if (hasEchoedSeparator(en)) return true
  return nonBlank(en) > nonBlank(src) + 1
}

function personOf(m) {
  const roman = String(m?.roman ?? '').trim()
  const slug = String(m?.slug ?? '')
  const i = slug.indexOf('_')
  if (!roman || i <= 0) return null
  const surname = slug.slice(0, i)
  const given = slug.slice(i + 1)
  const words = roman.split(/\s+/)
  return {
    name: `${surname} ${given}`.trim(),
    roman,
    surname,
    given,
    givenRo: words.length > 1 ? words.slice(0, -1).join(' ') : words[0],
    surnameRo: words.length > 1 ? words.at(-1) : roman,
  }
}

/** "The author is 谷口 愛季 = Airi Taniguchi (谷口 = Taniguchi, 愛季 = Airi)." */
export function nameGlossary(members, slug) {
  const all = members ?? []
  const authorEntry = all.find((m) => String(m?.slug ?? '') === slug)
  /* Scope the roster to the author's site: a cross-group glossary let E4B fill
     an implicit subject with a member from another group (Nogizaka
     菅原_咲月/183623 became "Konomi Asai", a Sakurazaka member). Members
     without site metadata keep the unscoped roster. */
  const site = String(authorEntry?.site ?? '').trim()
  const scoped = site ? all.filter((m) => String(m?.site ?? '').trim() === site) : all
  const named = scoped.map((m) => [String(m?.slug ?? ''), personOf(m)]).filter(([, p]) => p)
  const author = named.find(([s]) => s === slug)?.[1]
  const lines = []
  if (author) {
    lines.push(
      `The author is ${author.name} = ${author.roman}` +
        (author.given
          ? ` (${author.surname} = ${author.surnameRo}, ${author.given} = ${author.givenRo})`
          : '') +
        '.',
    )
  }
  const others = named.filter(([s]) => s !== slug).map(([, p]) => p)
  if (others.length) {
    lines.push(
      'Member names — use exactly these romanizations: ' +
        others.map((p) => `${p.name} = ${p.roman}`).join('; ') +
        '.',
    )
  }
  return lines.join(' ')
}

function preRomanize(text, forms, songs, site, shows = SHOW_TITLES) {
  let s = romanizeDetectedShows(String(text ?? ''), shows)
  s = romanizeDetectedSongs(s, songs, { site })
  if (forms?.length) s = romanizeNames(s, forms)
  return s
}

export function postMessages({
  title = '',
  text = '',
  slug = '',
  members = [],
  romanize = false,
  songs = [],
  shows = SHOW_TITLES,
  site = null,
}) {
  const forms = buildNameForms(members)(slug)
  const t = romanize ? preRomanize(title, forms, songs, site, shows) : String(title)
  const body = romanize ? preRomanize(text, forms, songs, site, shows) : String(text)
  const hits = [...findSongSpans(String(title ?? ''), songs, { site }), ...findSongSpans(String(text ?? ''), songs, { site })]
  const showHits = [
    ...findShowSpans(String(title ?? ''), shows),
    ...findShowSpans(String(text ?? ''), shows),
  ]
  const glossary = [nameGlossary(members, slug), songGlossary(hits), showGlossary(showHits)]
    .filter(Boolean)
    .join(' ')
  const head = glossary ? `${INSTR_POST} ${glossary}` : INSTR_POST
  const titleLine = t.trim()
  const content = titleLine
    ? `${head}\n\n---\nTitle: ${titleLine}\n\n${body.trim()}`
    : `${head}\n\n---\n${body.trim()}`
  return [{ role: 'user', content }]
}

const ctxLine = (m) => String(m?.text ?? '').trim() || `[${m?.type || 'media'}]`

/** [system = instructions, user = context window + target] — same shape as the
    off-box client: the role boundary is what keeps a window from being
    translated along with the target. */
export function messageMessages({
  text = '',
  slug = '',
  members = [],
  before = [],
  after = [],
  romanize = false,
  songs = [],
  shows = SHOW_TITLES,
  site = null,
}) {
  const forms = buildNameForms(members)(slug)
  const target = romanize ? preRomanize(text, forms, songs, site, shows) : String(text)
  const hits = findSongSpans(String(text ?? ''), songs, { site })
  const showHits = findShowSpans(String(text ?? ''), shows)
  const glossary = [nameGlossary(members, slug), songGlossary(hits), showGlossary(showHits)]
    .filter(Boolean)
    .join(' ')
  const system = glossary ? `${INSTR_MSG} ${glossary}` : INSTR_MSG
  if (!before.length && !after.length)
    return [
      { role: 'system', content: system },
      { role: 'user', content: target.trim() },
    ]
  const line = (m) => (romanize ? preRomanize(ctxLine(m), forms, songs, site, shows) : ctxLine(m))
  const block = [
    ...before.map((m) => `[earlier] ${line(m)}`),
    ...after.map((m) => `[later] ${line(m)}`),
  ].join('\n')
  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content:
        'Context — other messages from the same conversation, in chronological ' +
        `order (reference only, do not translate):\n${block}\n\n---\n${target.trim()}`,
    },
  ]
}

/** Split a long post at sentence boundaries, each part ≤ maxChars. */
export function splitSentences(text, maxChars) {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n')
  if (clean.length <= maxChars) return [clean]
  const parts = []
  let cur = ''
  for (const raw of clean.split(/(?<=[。！？!?\n])/)) {
    let piece = raw
    while (piece.length > maxChars) {
      // one monster sentence: hard-split at the last 、 or space
      const cut = Math.max(piece.lastIndexOf('、', maxChars), piece.lastIndexOf(' ', maxChars))
      const at = cut >= maxChars / 2 ? cut : maxChars
      parts.push(piece.slice(0, at + 1))
      piece = piece.slice(at + 1)
    }
    if (cur && cur.length + piece.length > maxChars) {
      parts.push(cur)
      cur = piece
    } else cur += piece
  }
  if (cur.trim()) parts.push(cur)
  return parts.filter((p) => p.trim())
}

/** Nearest-first trim of the message window to a character budget. */
export function trimWindow(window, contextChars) {
  const before = [...(window?.before ?? [])]
  const after = [...(window?.after ?? [])]
  const b = []
  const a = []
  let budget = Math.max(0, contextChars)
  while (before.length || after.length) {
    if (before.length) {
      const row = before[before.length - 1]
      const len = String(row?.text ?? '').length
      if (len <= budget) {
        budget -= len
        b.unshift(before.pop())
      } else before.length = 0
    }
    if (after.length) {
      const row = after[0]
      const len = String(row?.text ?? '').length
      if (len <= budget) {
        budget -= len
        a.push(after.shift())
      } else after.length = 0
    }
  }
  return { before: b, after: a }
}

async function chat(endpoint, body, timeoutMs) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) throw new Error(`http ${res.status}`)
  const json = await res.json()
  const content = json?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error('no completion')
  return content.trim()
}

/**
 * Wait until the local llama.cpp sidecar can serve (its /health answers 200).
 * The viewer's boot build can start before the sidecar has loaded its GGUF
 * (503 while loading) and the sidecar may be asleep — /health answers either
 * way once it is up, and the first completion wakes it.
 *
 * @returns {Promise<boolean>} false when it never came up inside the budget
 */
export async function probeTranslator(endpoint, log = () => {}, { budgetMs = 60000, everyMs = 1500 } = {}) {
  const health = String(endpoint).replace(/\/v1\/.*$/, '/health')
  const deadline = Date.now() + budgetMs
  let lastErr = null
  for (let i = 0; Date.now() < deadline; i++) {
    try {
      const res = await fetch(health, { signal: AbortSignal.timeout(5000) })
      if (res.ok) return true
      lastErr = `http ${res.status}`
    } catch (e) {
      lastErr = e.message
    }
    await new Promise((r) => setTimeout(r, everyMs))
  }
  log(
    `! en filler: translator at ${health} not reachable after ${Math.round(budgetMs / 1000)}s (${lastErr}) — ` +
      'rows stay targets for the next build',
  )
  return false
}

/**
 * The LLM filler. `post()`/`message()` never throw: a failure logs and returns
 * null, so the row stays a target for the next build (which runs minutes later).
 *
 * @param {object} o
 * @param {string} o.endpoint   OpenAI-compatible URL (…/v1/chat/completions)
 * @param {string} [o.src]      DB src label, e.g. 'e2b'
 * @param {Array}  [o.members]  archive members [{slug, roman}]
 * @param {number} [o.contextChars] trim the caller's ±N window to this many chars
 * @param {number} [o.maxChars] longest single request (source chars)
 * @param {number} [o.maxTokens]
 * @param {number} [o.timeoutMs]
 * @param {(messages: Array, opts: {maxTokens: number, timeoutMs: number}) => Promise<string>} [o.call]
 *        optional transport override — used by the hosted-model backfill client
 *        so it shares these prompts/guards without llama.cpp's request body
 * @param {(m: string) => void} [o.log]
 */
export function buildLlmFiller({
  endpoint,
  src = 'gemma',
  members = [],
  songs = [],
  shows = SHOW_TITLES,
  contextChars = 2500,
  maxChars = 5000,
  maxTokens = 3000,
  timeoutMs = 240000,
  retries = 3,
  call = null,
  log = () => {},
}) {
  const formsFor = buildNameForms(members)
  const stat = { requests: 0, posts: 0, messages: 0, failed: 0, woke: 0 }
  const memberSite = new Map((members ?? []).map((m) => [String(m?.slug ?? ''), m?.site ?? null]))

  async function complete(messages) {
    stat.requests++
    if (call) {
      const content = await call(messages, { maxTokens, timeoutMs })
      if (typeof content !== 'string') throw new Error('no completion')
      return content.trim()
    }
    return chat(
      endpoint,
      {
        messages,
        temperature: 0,
        top_k: 1,
        max_tokens: maxTokens,
        stream: false,
        chat_template_kwargs: { enable_thinking: false },
      },
      timeoutMs,
    )
  }

  /** One unit of source text through the guards; throws on failure. */
  async function translateUnit({ build, srcText, slug, label, useCtxInitially }) {
    const forms = formsFor(slug)
    const site = memberSite.get(slug) ?? null
    let useCtx = Boolean(useCtxInitially)
    let romanize = false
    let lastErr = null
    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        let en = await complete(build({ useCtx, romanize }))
        if (!en) throw new Error('empty translation')
        if (looksLikeThinking(en)) throw new Error('completion is a thinking trace')
        if (looksUntranslated(en, srcText)) throw new Error('completion looks untranslated')
        if (hasEchoedSeparator(en))
          throw new Error('completion echoed the prompt --- separator')
        if (useCtx && looksLeaked(en, srcText)) throw new Error('context leaked into the translation')
        if (looksInvented(en, srcText))
          throw new Error('completion invented text for a non-Japanese source')
        if (hasPlaceholder(srcText) && !hasPlaceholder(en)) {
          if (useCtx) throw new Error('completion dropped the %%% placeholder')
          const fixed = repairPlaceholder(srcText, en)
          if (fixed === null) throw new Error('completion dropped the %%% placeholder')
          en = fixed
        }
        en = canonicalizeShowTitles(en, shows)
        if (!romanize) {
          const missing = missingNames(srcText, en, forms)
          const badSongs = missingSongTitles(srcText, en, songs, { site })
          const badShows = missingShowTitles(srcText, en, shows)
          if (missing.length || badSongs.length || badShows.length) {
            romanize = true
            const parts = []
            if (missing.length) parts.push('names: ' + missing.map(([k, v]) => `${k}→${v}`).join(', '))
            if (badSongs.length) parts.push('songs: ' + badSongs.map((b) => `${b.alias}→${b.title}`).join(', '))
            if (badShows.length) parts.push('shows: ' + badShows.map((b) => `${b.alias}→${b.title}`).join(', '))
            log(`  ~ ${label}: ${parts.join('; ')} — retrying with pre-romanized source`)
            continue
          }
        } else {
          const badSongs = missingSongTitles(srcText, en, songs, { site })
          const badShows = missingShowTitles(srcText, en, shows)
          if (badSongs.length || badShows.length) {
            const parts = []
            if (badSongs.length) parts.push('songs: ' + badSongs.map((b) => b.title).join(', '))
            if (badShows.length) parts.push('shows: ' + badShows.map((b) => b.title).join(', '))
            throw new Error('canonical title missing after pre-romanization: ' + parts.join('; '))
          }
        }
        return en
      } catch (e) {
        lastErr = e
        if (useCtx) {
          useCtx = false
          log(`  ~ ${label}: ${String(e.message).slice(0, 80)} — retrying without context`)
          continue
        }
        if (attempt < retries - 1) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
      }
    }
    throw lastErr ?? new Error('translation failed')
  }

  return {
    src,
    stat,
    async post(p) {
      const slug = String(p.member_key ?? '')
      const site = memberSite.get(slug) ?? null
      const title = String(p.title ?? '').trim()
      const body = String(p.body ?? '').trim()
      const parts = splitSentences(body, maxChars)
      const out = []
      try {
        for (let i = 0; i < parts.length; i++) {
          const head = i === 0 ? title : ''
          out.push(
            await translateUnit({
              srcText: `${head}\n${parts[i]}`,
              slug,
              label: `${slug}/${p.post_id}${parts.length > 1 ? `#${i + 1}` : ''}`,
              useCtxInitially: false,
              build: ({ useCtx, romanize }) =>
                postMessages({ title: head, text: parts[i], slug, members, romanize, songs, shows, site }),
            }),
          )
        }
        stat.posts++
        return { en: out.join('\n\n').trim(), src }
      } catch (e) {
        stat.failed++
        log(`  ! ${slug}/${p.post_id}: ${String(e.message).slice(0, 90)}`)
        return null
      }
    },
    /** window: { before, after } rows from the caller's DB query. */
    async message(m, window = { before: [], after: [] }) {
      const slug = String(m.slug ?? '')
      const site = memberSite.get(slug) ?? null
      const text = String(m.text ?? '').trim()
      const trimmed = trimWindow(window, contextChars)
      const hasCtx = Boolean(trimmed.before.length || trimmed.after.length)
      try {
        const en = await translateUnit({
          srcText: text,
          slug,
          label: `${slug}/${m.msg_id}`,
          useCtxInitially: hasCtx,
          build: ({ useCtx, romanize }) =>
            messageMessages({
              text,
              slug,
              members,
              before: useCtx ? trimmed.before : [],
              after: useCtx ? trimmed.after : [],
              romanize,
              songs,
              shows,
              site,
            }),
        })
        stat.messages++
        return { en, src }
      } catch (e) {
        stat.failed++
        log(`  ! ${slug}/${m.msg_id}: ${String(e.message).slice(0, 90)}`)
        return null
      }
    },
  }
}
