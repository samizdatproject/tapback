import type { Card } from '../net'
import { LIST_MAX_ITEMS, ROW_MAX_BYTES, ROW_MAX_CHARS, ROW_UNITS, fitRow } from './format'
import { BODY, FOOTER, HEADER, type Page } from './manager'
import { LINE_UNITS, fitWidth } from './text'

export type Reply =
  | { kind: 'text'; label: string; text: string }
  | { kind: 'reaction'; label: string; reaction: string }
  | { kind: 'dictate'; label: string }

const REACTION_LABEL = /^react:\s*thumbs up$/i

/** Server suggestions → list items, ending with "Dictate…" (tap to start, tap to stop) unless `dictation` is off. */
export function buildReplies(suggestions: string[], dictation = true): Reply[] {
  const seen = new Set<string>()
  const out: Reply[] = []
  for (const raw of suggestions) {
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!text || seen.has(text.toLowerCase())) continue
    seen.add(text.toLowerCase())
    const label = fitRow(text, ROW_MAX_CHARS, ROW_MAX_BYTES, ROW_UNITS)
    out.push(REACTION_LABEL.test(text) ? { kind: 'reaction', label, reaction: '👍' } : { kind: 'text', label, text })
  }
  if (!dictation) return out.slice(0, LIST_MAX_ITEMS)
  return [...out.slice(0, LIST_MAX_ITEMS - 1), { kind: 'dictate', label: 'Dictate…' }]
}

export function repliesHeader(card: Card): string {
  if (!card.replyTo) return fitWidth(`To ${card.chat.title.trim() || 'this chat'}`, LINE_UNITS)
  const who = card.replyTo.sender.trim() || 'them'
  const quote = card.replyTo.text.replace(/\s+/g, ' ').trim()
  const head = `Re ${who}: "`
  return fitWidth(head + quote, LINE_UNITS - 1) + '"'
}

export function repliesPage(card: Card, replies: Reply[]): Page {
  return {
    id: 'replies',
    texts: [
      { name: 'hdr', ...HEADER, content: repliesHeader(card), dim: true },
      { name: 'ftr', ...FOOTER, content: 'tap send · 2x back', dim: true },
    ],
    list: { name: 'replies', ...BODY, items: replies.map(r => r.label) },
    // No menu on this page (design rule): the OS menu would compete with list taps.
  }
}
