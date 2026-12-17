import DOMPurify from 'isomorphic-dompurify'

/** As a URL parser reads it: tabs and newlines anywhere, and leading controls and spaces, are ignored */
function normalizeUrl(value: string) {
  const compact = value.replace(/[\t\n\r]/g, '')
  let start = 0
  while (start < compact.length && compact.charCodeAt(start) <= 32) start++
  return compact.slice(start)
}

// An allow-list, not a block-list: the frame shares the app's origin, so a
// relative URL ("/api/...") would reach our own server with the reader's
// cookies. Only what the message carries itself loads, plus absolute remote
// URLs once the reader allows them. The frame's policy backs this up
const EMBEDDED = /^(?:data|cid):/i
const ABSOLUTE_REMOTE = /^(?:https?:)?[\\/]{2}/i

// sanitize() is synchronous, so the hooks read the options of the call in progress
let current: { allowRemote: boolean, blocked: boolean } = { allowRemote: false, blocked: false }

function urlAllowed(value: string): boolean {
  const url = normalizeUrl(value)
  return EMBEDDED.test(url) || (current.allowRemote && ABSOLUTE_REMOTE.test(url))
}

/** Something was dropped that showing remote content might bring back */
function block() {
  if (!current.allowRemote) current.blocked = true
}

/** The URLs of a srcset, each with its descriptors ("a.png 2x"); data: URLs may hold commas */
function srcsetCandidates(value: string): { url: string, text: string }[] {
  const candidates: { url: string, text: string }[] = []
  let i = 0
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i]!)) i++
    if (i >= value.length) break
    const from = i
    while (i < value.length && !/\s/.test(value[i]!)) i++
    let url = value.slice(from, i)
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '')
      candidates.push({ url, text: url })
      continue
    }
    let depth = 0
    while (i < value.length && (depth > 0 || value[i] !== ',')) {
      if (value[i] === '(') depth++
      else if (value[i] === ')') depth = Math.max(0, depth - 1)
      i++
    }
    candidates.push({ url, text: value.slice(from, i).trim() })
  }
  return candidates
}

const CSS_IMPORT = /@import[^;]*;?/gi
// A function name written with escapes ("u\72l(") is still that function.
// Matched whole runs only (the lookbehind), so a long name can't make it backtrack
const CSS_NAME = /(?<![\w\\-])(?:[\w-]|\\[0-9a-f]{1,6}\s?|\\[^\n0-9a-f])+(?=\()/gi
// Functions whose quoted strings are image URLs too; one level of nested url() inside
const CSS_IMAGE_FN = /(?:-webkit-)?image(?:-set)?\(((?:[^()]|\([^()]*\))*)\)/gi
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi
const CSS_STRING = /"([^"]*)"|'([^']*)'/g

function unescapeCss(name: string): string {
  return name.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex: string | undefined, char: string | undefined) => {
    const code = hex ? Number.parseInt(hex, 16) : 0
    return hex ? (code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '\uFFFD') : char!
  })
}

function cleanCss(css: string): string {
  let cleaned = css.includes('\\') ? css.replace(CSS_NAME, name => name.includes('\\') ? unescapeCss(name) : name) : css
  cleaned = cleaned.replace(CSS_IMPORT, () => {
    block()
    return ''
  })
  cleaned = cleaned.replace(CSS_IMAGE_FN, (match, args: string) => {
    const urls = [...args.matchAll(CSS_URL)].map(m => m[1] ?? m[2] ?? m[3] ?? '')
    const strings = [...args.replace(CSS_URL, '').matchAll(CSS_STRING)].map(m => m[1] ?? m[2] ?? '')
    if ([...urls, ...strings].every(urlAllowed)) return match
    block()
    return 'none'
  })
  return cleaned.replace(CSS_URL, (match, double?: string, single?: string, bare?: string) => {
    if (urlAllowed(double ?? single ?? bare ?? '')) return match
    block()
    return 'none'
  })
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && node.hasAttribute('href')) {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }

  for (const attr of ['src', 'background', 'poster']) {
    const value = node.getAttribute(attr)
    if (value === null || urlAllowed(value)) continue
    node.removeAttribute(attr)
    if (value.trim()) block()
  }
  const srcset = node.getAttribute('srcset')
  if (srcset !== null) {
    const candidates = srcsetCandidates(srcset)
    const kept = candidates.filter(c => urlAllowed(c.url))
    if (kept.length < candidates.length) block()
    if (kept.length) node.setAttribute('srcset', kept.map(c => c.text).join(', '))
    else node.removeAttribute('srcset')
  }
  const style = node.getAttribute('style')
  if (style) node.setAttribute('style', cleanCss(style))
})

DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName === 'style' && node.textContent) {
    node.textContent = cleanCss(node.textContent)
  }
})

/**
 * Makes email HTML safe for a sandboxed iframe: no scripts, forms or event
 * handlers, links open in a new tab, and remote content is dropped unless
 * `allowRemote` (tracking pixels included). Relative URLs always go: in the
 * frame they would point at this app.
 */
export function sanitizeEmailHtml(html: string, allowRemote: boolean): { html: string, remoteContent: boolean } {
  current = { allowRemote, blocked: false }
  const clean = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: ['script', 'form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'meta', 'link', 'svg', 'math'],
    FORBID_ATTR: ['action', 'formaction'],
    ADD_TAGS: ['style'],
    ADD_ATTR: ['target']
  })
  return { html: clean, remoteContent: current.blocked }
}

/** Drops <style>, <script> and <head> blocks in one pass (an unclosed one runs to the end) */
function stripBlocks(html: string): string {
  const lower = html.toLowerCase()
  const open = /<(style|script|head)\b/g
  let out = ''
  let from = 0
  for (let match = open.exec(lower); match; match = open.exec(lower)) {
    if (match.index < from) continue
    out += html.slice(from, match.index)
    const close = lower.indexOf(`</${match[1]}`, match.index)
    if (close < 0) return out
    const end = lower.indexOf('>', close)
    from = end < 0 ? html.length : end + 1
    open.lastIndex = from
  }
  return out + html.slice(from)
}

/**
 * Rough HTML → text, for previews and the plain-text part of outgoing mail.
 * Every pattern here stops at the next `<`, so hostile markup stays linear
 */
export function htmlToText(html: string): string {
  return stripBlocks(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<li[^<>]*>/gi, '- ')
    .replace(/<[^<>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, '\'')
    // Past the last code point fromCodePoint throws, and one message would take the whole list down
    .replace(/&#(\d+);/g, (_, n) => Number(n) <= 0x10FFFF ? String.fromCodePoint(Number(n)) : '')
    // Line by line: a regex over the whole text is quadratic on long runs of spaces
    .split('\n').map(line => line.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A signature is the user's own HTML: remote logos stay, scripts and forms go */
export function sanitizeSignature(html: string): string {
  current = { allowRemote: true, blocked: false }
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['script', 'form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'meta', 'link', 'math', 'style'],
    FORBID_ATTR: ['action', 'formaction'],
    ADD_ATTR: ['target']
  }).trim()
}
