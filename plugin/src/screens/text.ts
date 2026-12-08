// Width model for the glasses font, which is proportional. One unit is
// roughly an average lowercase letter, about 10 px. Calibrated against
// simulator screenshots: a 568 px text line holds about 56 units; "W" and CJK
// characters are much wider than the average.

const NARROW = new Set(" ilj.,:;'!|I`·")
const SEMI = new Set('frt()[]{}-"/')
// Measured in the simulator: a line of 52 of these wraps (about 11 px each), while 52 of
// c, e, o or s still fits.
const MEDIUM = new Set('abdghnpquvxy')
const WIDE = new Set('mw')
// Cyrillic, also measured: 52 of о, е or а fit in 45 units' room, ж and ш wrap at about 43–45
// and Ж at about 36, so the wide letters and the capitals count more.
const WIDE_CYRILLIC = new Set('жшщюмыфЖШЩЮМЫФ')
const WIDEST = new Set('MW@%')

export function charWidth(ch: string): number {
  if (NARROW.has(ch)) return 0.6
  if (SEMI.has(ch)) return 0.8
  if (MEDIUM.has(ch)) return 1.1
  if (WIDE.has(ch)) return 1.35
  if (WIDEST.has(ch)) return 1.6
  if (/[A-Z0-9]/.test(ch)) return 1.2
  const cp = ch.codePointAt(0) ?? 0
  if (cp < 0x80) return 1
  if (WIDE_CYRILLIC.has(ch)) return ch === ch.toLowerCase() ? 1.4 : 1.6
  if (cp >= 0x0410 && cp <= 0x042f) return 1.3 // Cyrillic capitals
  if (cp <= 0x04ff) return 1.15 // Latin-1, extended Latin, Greek, Cyrillic
  if (cp === 0x2026) return 1 // …
  if (cp >= 0x2500 && cp <= 0x25ff) return 1.4 // box drawing, blocks, shapes
  return 2.3 // CJK (renders, ~22 px), emoji (dropped by the font; stay conservative)
}

// Glyphs the glasses font has no use for: control characters (except newline), bidi and
// zero-width marks (but not U+200C, the Persian half-space), variation selectors, skin tones, flag letters and tags, and emoji from
// U+2600 up. The firmware silently drops what it can't draw, so they would only throw off the
// width model. ★ is kept: TapBack draws it for VIP chats.
const INVISIBLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b\u200d-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\u20e3\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}\u{e0000}-\u{e007f}]/gu
const EMOJI = /\p{Extended_Pictographic}/u

/** Text from Telegram made safe for the glasses: no emoji or invisible marks, tabs as spaces. */
export function glassesText(text: string): string {
  let out = ''
  for (const ch of text.replace(/\t/g, ' ').replace(INVISIBLE, '')) {
    if (ch !== '★' && (ch.codePointAt(0) ?? 0) >= 0x2600 && EMOJI.test(ch)) continue
    out += ch
  }
  return out.replace(/ {2,}/g, ' ')
}

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair. */
export function safeSlice(text: string, max: number): string {
  if (text.length <= max) return text
  const code = text.charCodeAt(max - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}

export function textWidth(text: string): number {
  let w = 0
  for (const ch of text) w += charWidth(ch)
  return w
}

/**
 * Units that safely fit one line of a full-width container. Kept about 8%
 * under the measured 56 so our explicit line breaks always win over the
 * firmware's own wrapping.
 */
export const LINE_UNITS = 52

/** Cuts to `units`, ending in "…" when cut. */
export function fitWidth(text: string, units: number): string {
  if (textWidth(text) <= units) return text
  const room = units - charWidth('…')
  let w = 0
  let out = ''
  for (const ch of text) {
    const cw = charWidth(ch)
    if (w + cw > room) break
    out += ch
    w += cw
  }
  return out.trimEnd() + '…'
}

/** Greedy word wrap into lines of at most `units`; overlong words are split. */
export function wrapText(text: string, units = LINE_UNITS): string[] {
  const lines: string[] = []
  for (const para of text.replace(/\r/g, '').split('\n')) {
    let line = ''
    let lineW = 0
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const wordW = textWidth(word)
      const gap = line ? charWidth(' ') : 0
      if (lineW + gap + wordW <= units) {
        line += (line ? ' ' : '') + word
        lineW += gap + wordW
        continue
      }
      if (line) lines.push(line)
      line = ''
      lineW = 0
      for (const ch of word) {
        const cw = charWidth(ch)
        if (lineW + cw > units) {
          lines.push(line)
          line = ''
          lineW = 0
        }
        line += ch
        lineW += cw
      }
    }
    lines.push(line)
  }
  // Drop blank lines at the end; keep ones between paragraphs.
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}
