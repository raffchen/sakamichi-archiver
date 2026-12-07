import DOMPurify from 'dompurify'

/* Blog bodies are stored verbatim from the official app's API (grab-blog.py
   doesn't rewrite HTML) and come in three shapes — even within one member's
   archive, so this is detected per post:
     1. line-per-<div>                       (~44% of posts — already safe)
     2. one big <p>, lines split by <br>     (~34% — translation-hostile)
     3. raw text/images split by <br>        (~15% — translation-hostile)
   plus legacy captures wrapped in full <html> documents (~2%).

   Google Translate (page translation) translates per block-level element and
   drops inline <br>s, so shapes 2 and 3 collapse into one big paragraph.
   normalizeBlogContent() splits <br>-separated runs into their own <div>
   blocks before the HTML hits {@html} — every line then becomes an
   independently translatable block and the line structure survives. Blank
   lines become <div><br></div>, the same one-line spacer a bare <br> after a
   block element renders as. Shape 1 (and any subtree without <br>) passes
   through untouched, so the output is stable/idempotent. */

const INLINE = new Set([
  'A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'CODE', 'DATA', 'DFN', 'EM', 'FONT',
  'I', 'KBD', 'MARK', 'Q', 'RB', 'RP', 'RT', 'S', 'SAMP', 'SMALL', 'SPAN',
  'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'WBR',
])

/* The archived HTML is third-party content. normalizeBlogContent only fixes
   layout, so keep rendering behind a strict allowlist: no active embeds,
   event handlers, forms, style elements or URL-bearing presentational CSS.
   The original text colours/margins (and the normalizer's cleanup) still
   survive through the small style-property allowlist below. */
const ALLOWED_TAGS = [
  'A', 'ABBR', 'ARTICLE', 'ASIDE', 'B', 'BDI', 'BDO', 'BLOCKQUOTE', 'BR',
  'CAPTION', 'CENTER', 'CITE', 'CODE', 'COL', 'COLGROUP', 'DD', 'DEL',
  'DETAILS', 'DFN', 'DIV', 'DL', 'DT', 'EM', 'FIGCAPTION', 'FIGURE', 'FONT',
  'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'I', 'IMG',
  'INS', 'KBD', 'LI', 'MAIN', 'MARK', 'NAV', 'OL', 'P', 'PRE', 'Q', 'RP',
  'RT', 'RUBY', 'S', 'SAMP', 'SECTION', 'SMALL', 'SPAN', 'STRIKE', 'STRONG',
  'SUB', 'SUMMARY', 'SUP', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD',
  'TIME', 'TR', 'U', 'UL', 'VAR', 'WBR',
].map((tag) => tag.toLowerCase())

const ALLOWED_ATTR = [
  'href', 'src', 'alt', 'title', 'width', 'height', 'style', 'dir', 'lang',
  'target', 'rel', 'referrerpolicy', 'loading', 'decoding', 'colspan',
  'rowspan', 'scope', 'start', 'value', 'datetime', 'cite', 'open', 'type',
  'align', 'valign', 'border', 'cellpadding', 'cellspacing',
]

/* CSS properties that cannot take the post out of its reading column or load
   a remote URL. position/inset/z-index/transform/background shorthand etc.
   are deliberately absent; `background-color` is safe. */
const SAFE_STYLE_PROPS = new Set([
  'color', 'background-color', 'font', 'font-family', 'font-size',
  'font-style', 'font-variant', 'font-weight', 'line-height', 'letter-spacing',
  'word-spacing', 'text-align', 'text-decoration', 'text-decoration-color',
  'text-decoration-line', 'text-decoration-style', 'text-indent',
  'text-transform', 'white-space', 'word-break', 'word-wrap', 'overflow-wrap',
  'vertical-align', 'direction', 'unicode-bidi', 'width', 'height', 'max-width',
  'min-width', 'max-height', 'min-height', 'margin', 'margin-top',
  'margin-right', 'margin-bottom', 'margin-left', 'padding', 'padding-top',
  'padding-right', 'padding-bottom', 'padding-left', 'border', 'border-top',
  'border-right', 'border-bottom', 'border-left', 'border-color',
  'border-style', 'border-width', 'border-radius', 'border-collapse',
  'border-spacing', 'display', 'float', 'clear', 'box-sizing',
  '-webkit-text-size-adjust', 'text-size-adjust', '-webkit-text-fill-color',
])

const UNSAFE_STYLE_VALUE = /url\s*\(|expression\s*\(|javascript\s*:|@import|behavior\s*:|-moz-binding/i
const BASE_HREF = typeof location !== 'undefined' ? location.href : 'http://localhost/'

/* The archived posts pin their own type sizes inline (`font-size: 12px`,
   `font: 700 18px/1.5 …`). Those must survive — a post's caption stays
   smaller than its body — but they must also ride the reader's text size,
   which a fixed px value can't do. So absolute lengths get wrapped in the
   same multiplier the CSS uses: 20px stays 20px at 1× and becomes 40px at
   2×, and every other element keeps its ratio to it.

   Only ABSOLUTE units are wrapped. em, %, ex/ch and the size keywords
   resolve against the parent's computed size, which is already scaled
   (the post body's base font-size reads the variable), so wrapping them
   would scale twice. rem counts as absolute here: the root font size is
   the app's 15px and is not scaled. */
const ABS_LENGTH = /(-?\d*\.?\d+)(px|pt|pc|in|cm|mm|q|rem)\b/gi

/** wrap absolute CSS lengths in the reader's text-size multiplier */
export function scaleAbsoluteLengths(value: string): string {
  /* already wrapped — never double up on a re-sanitized string */
  if (value.includes('var(--post-scale')) return value
  return value.replace(ABS_LENGTH, (_, n, unit) => `calc(${n}${unit} * var(--post-scale, 1))`)
}

/* the properties whose lengths are TYPE measurements: sizes plus the fixed
   line-heights that would otherwise stay put while the text grows */
const SCALED_PROPS = new Set(['font-size', 'line-height', 'font'])

function cleanStyle(el: Element) {
  const style = el.getAttribute('style')
  if (!style) return
  const kept: string[] = []
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':')
    if (colon < 1) continue
    const prop = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    if (!value || !SAFE_STYLE_PROPS.has(prop) || UNSAFE_STYLE_VALUE.test(value)) continue
    kept.push(`${prop}: ${SCALED_PROPS.has(prop) ? scaleAbsoluteLengths(value) : value}`)
  }
  if (kept.length) el.setAttribute('style', kept.join('; '))
  else el.removeAttribute('style')
}

function normalizeAnchor(a: Element) {
  const href = a.getAttribute('href')
  a.removeAttribute('referrerpolicy')
  if (!href || /^\s*(?:javascript|vbscript|data):/i.test(href)) {
    if (href) a.removeAttribute('href')
    a.removeAttribute('target')
    a.removeAttribute('rel')
    return
  }
  let url: URL
  try {
    url = new URL(href, BASE_HREF)
  } catch {
    a.removeAttribute('target')
    a.removeAttribute('rel')
    return
  }
  const external =
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.origin !== new URL(BASE_HREF).origin
  if (external) {
    a.setAttribute('target', '_blank')
    a.setAttribute('rel', 'noopener noreferrer')
    a.setAttribute('referrerpolicy', 'no-referrer')
  } else {
    a.removeAttribute('target')
    a.removeAttribute('rel')
  }
}

const purifier = DOMPurify(window)
purifier.addHook('afterSanitizeAttributes', (node) => {
  if (!(node instanceof Element)) return
  cleanStyle(node)
  if (node.tagName === 'A') normalizeAnchor(node)
})

/** sanitize archived blog markup before it reaches {@html} */
export function sanitizeBlogContent(html: string): string {
  if (!html) return html
  return purifier.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_CONTENTS: ['script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: true,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  }) as string
}

const isElem = (n: Node): n is Element => n.nodeType === 1
const isBr = (n: Node) => isElem(n) && (n as Element).tagName === 'BR'
/** whitespace-only text — or an element carrying no visible content at all
    (upstream encodes blank lines as empty <span>s) — renders as nothing */
const isBlank = (n: Node): boolean => {
  if (n.nodeType === 3) return !(n.textContent ?? '').trim()
  if (!isElem(n)) return false
  const el = n as Element
  if (el.tagName === 'IMG' || el.querySelector('img, video, iframe, svg, canvas, picture')) return false
  return !(el.textContent ?? '').trim()
}

/** split a child-node stream into block elements at <br> boundaries */
function blocks(doc: Document, nodes: Node[]): Element[] {
  const out: Element[] = []
  let run: Node[] = []
  const flush = (byBr: boolean) => {
    const blank = run.every(isBlank)
    // a flush that isn't caused by a <br> separator (e.g. an <img> starting
    // its own block) must not invent a blank line out of an empty run
    if (!byBr && (blank || !run.length)) {
      run = []
      return
    }
    const div = doc.createElement('div')
    if (blank) div.appendChild(doc.createElement('br'))
    else for (const n of run) div.appendChild(n)
    out.push(div)
    run = []
  }
  for (const n of nodes) {
    if (isBr(n)) {
      flush(true)
    } else if (n.nodeType === 3 || (isElem(n) && INLINE.has((n as Element).tagName))) {
      // inline content accumulates into a run — unless it wraps a <br>, in
      // which case it dissolves so its lines split too
      if (isElem(n) && (n as Element).querySelector('br')) {
        flush(false)
        out.push(...blocks(doc, [...(n as Element).childNodes]))
      } else {
        run.push(n)
      }
    } else if (isElem(n)) {
      // block-level element: its own translation block
      flush(false)
      const el = n as Element
      if (el.querySelector('br')) out.push(...blocks(doc, [...el.childNodes]))
      else out.push(el) // untouched subtree — nothing here can collapse
    } else {
      run.push(n) // comments and the like ride along with the text
    }
  }
  flush(false) // skips empty/blank runs — drops a trailing <br> like the source rendered it
  return out
}

/** upstream mail-app markup full-bleeds some photos: `width:
    calc(100% + 48px); margin-left: -24px` (Apple edge-to-edge export) — in
    the viewer that pushes the image past the left edge. Our CSS already fits
    (max-width: 100%) and centers (margin: 10px auto) content images, so drop
    the margin declarations from images and pure image wrappers and render
    them as if the upstream style wasn't there. Text margins stay. */
function stripImageMargins(root: ParentNode) {
  const targets = new Set<Element>([...root.querySelectorAll('img')])
  for (const el of [...root.querySelectorAll('*')]) {
    if (el !== root && !(el.textContent ?? '').trim() && el.querySelector('img')) targets.add(el)
  }
  for (const el of targets) {
    const style = el.getAttribute('style')
    if (!style || !/margin/i.test(style)) continue
    const kept = style
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d && !/^margin/i.test(d))
      .join('; ')
    if (kept) el.setAttribute('style', kept)
    else el.removeAttribute('style')
  }
}

/** relative luminance (WCAG) of an 0..1 sRGB channel triplet */
function luminance(r: number, g: number, b: number): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** is this CSS color value too dark to read on dark surfaces? Black and the
    official pages' dark-gray text palette (rgb(49,49,49), #454545, #313131,
    …) are pinned inline on thousands of posts — on dark surfaces text must
    inherit --ink instead. Colorful accents (link blues) and whites survive.
    Unresolvable values (var(), exotic syntax) count as NOT dark — never
    strip something we can't evaluate. */
export function isDarkTextColor(value: string): boolean {
  const v = value.trim().toLowerCase().replace(/\s*!important\s*$/i, '').replace(/\s+/g, ' ')
  if (v === 'transparent' || v === 'black' || v === 'currentcolor') return v !== 'currentcolor'
  let m = v.match(/^#([0-9a-f]{3,8})$/)
  if (m) {
    const h = m[1]
    const n =
      h.length <= 4
        ? h.split('').map((c) => parseInt(c + c, 16) / 255)
        : [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    return luminance(n[0], n[1], n[2]) < 0.2
  }
  m = v.match(/^rgba?\(([^)]+)\)$/)
  if (m) {
    const parts = m[1].split(/[,\/\s]+/).filter(Boolean).map(Number)
    if (parts.length < 3 || parts.slice(0, 3).some((x) => Number.isNaN(x))) return false
    return luminance(parts[0] / 255, parts[1] / 255, parts[2] / 255) < 0.2
  }
  return false
}

/** drop dark `color` declarations from inline styles (see isDarkTextColor).
    Unconditional: in light mode the stripped text inherits --ink (near-black)
    and looks the same; in dark mode it becomes readable instead of black-on-
    black. Other declarations — including background-color — are kept. */
function stripDarkInlineColors(root: ParentNode) {
  for (const el of root.querySelectorAll('[style]')) {
    const style = el.getAttribute('style')
    if (!style || !/color/i.test(style)) continue
    const kept = style
      .split(';')
      .filter((d) => {
        const m = d.trim().toLowerCase().match(/^(?:-webkit-)?(?:text-fill-)?color\s*:\s*(.+)$/)
        return !m || !isDarkTextColor(m[1])
      })
      .join('; ')
    if (kept) el.setAttribute('style', kept)
    else el.removeAttribute('style')
  }
}

/** dead hotlink hosts: dcimg.awalker.jp served old moblog photos through a
    referer gate that has since gone offline — every such link is a dead
    image now. Drop the <img> and unwrap anchors pointing there (keeping any
    text they carry) instead of rendering broken-image placeholders. */
const DEAD_HOST = /dcimg\.awalker\.jp/i

function stripDeadImages(root: ParentNode) {
  for (const img of [...root.querySelectorAll('img')]) {
    if (!DEAD_HOST.test(img.getAttribute('src') ?? '')) continue
    const prev = img.previousElementSibling
    const next = img.nextElementSibling
    img.remove()
    // the image usually sat on its own line — drop one of the <br>s that
    // surrounded it so its removal doesn't leave a stray blank line
    if (prev?.tagName === 'BR' && next?.tagName === 'BR') prev.remove()
  }
  for (const a of [...root.querySelectorAll('a')]) {
    if (!DEAD_HOST.test(a.getAttribute('href') ?? '')) continue
    a.replaceWith(...a.childNodes) // keep the label text; the link is dead
  }
}

/** rewrite translation-hostile bodies into line-per-block HTML (no-op when
    there's no <br> anywhere, and for subtrees that are already block-per-line) */
export function normalizeBlogContent(html: string): string {
  if (!html) return html
  // fast path: nothing can collapse (no <br>, not a legacy <html> document)
  // and no inline margins to strip — leave the string untouched
  if (
    !/<br[\s/>]/i.test(html) &&
    !/^<(!doctype|html)/i.test(html.trim()) &&
    !/margin/i.test(html) &&
    !/color\s*:/i.test(html) &&
    !DEAD_HOST.test(html)
  )
    return html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // parsing full <html> documents (legacy captures) drops head/meta for us
  stripDeadImages(doc.body)
  const frag = doc.createElement('div')
  for (const el of blocks(doc, [...doc.body.childNodes])) frag.appendChild(el)
  stripImageMargins(frag)
  stripDarkInlineColors(frag)
  return frag.innerHTML
}
