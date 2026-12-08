import { describe, expect, it } from 'vitest'
import type { InboxChat } from '../net'
import { textWidth } from './text'
import {
  INTRO_TEXT,
  INTRO_TEXT_HOSTED,
  LIST_MAX_ITEMS,
  ROW_MAX_BYTES,
  ROW_MAX_CHARS,
  ROW_UNITS,
  fit,
  fitRow,
  footerText,
  headerText,
  inboxHeader,
  inboxRow,
  inboxRows,
  planInbox,
} from './format'

const chat = (title: string, unread = 0): InboxChat => ({ id: title, title, kind: 'group', unread })
const bytes = (s: string) => new TextEncoder().encode(s).length

describe('inbox rows', () => {
  it('shows the unread count after the title', () => {
    expect(inboxRow(chat('Acme Work', 2))).toBe('Acme Work · 2')
    expect(inboxRow(chat('Alice'))).toBe('Alice')
  })

  it('truncates long titles but keeps the count', () => {
    const row = inboxRow(chat('A very long group title that keeps going and going and going', 12))
    expect(row.endsWith('… · 12')).toBe(true)
    expect(Array.from(row).length).toBeLessThanOrEqual(ROW_MAX_CHARS)
    expect(bytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES)
  })

  it('respects the byte cap for non-Latin titles and never splits a code point', () => {
    const row = inboxRow(chat('Рабочая группа по проекту и всё такое прочее', 3))
    expect(bytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES)
    expect(row).not.toContain('�')
    const emoji = fit('🎉'.repeat(30), 55, 63)
    expect(bytes(emoji)).toBeLessThanOrEqual(63)
    expect(Array.from(emoji).slice(0, -1).every(c => c === '🎉')).toBe(true)
  })

  it('collapses whitespace and names untitled chats', () => {
    expect(inboxRow(chat('  Line\none  ', 1))).toBe('Line one · 1')
    expect(inboxRow(chat('   '))).toBe('Untitled chat')
  })

  it('prefixes flagged chats with "!" and still fits the limits', () => {
    expect(inboxRow({ ...chat('Acme Work', 2), flag: '!' })).toBe('! Acme Work · 2')
    const row = inboxRow({ ...chat('Рабочая группа по проекту и всё такое прочее ещё', 12), flag: '!' })
    expect(row.startsWith('! ')).toBe(true)
    expect(bytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES)
    expect(Array.from(row).length).toBeLessThanOrEqual(ROW_MAX_CHARS)
  })

  it('prefixes VIP chats with ★ within the same limits', () => {
    expect(inboxRow({ ...chat('Acme Work', 1), flag: '★' })).toBe('★ Acme Work · 1')
    const row = inboxRow({ ...chat('A very long group title that keeps going and going and going on', 12), flag: '★' })
    expect(row.startsWith('★ ')).toBe(true)
    expect(row.endsWith('… · 12')).toBe(true)
    expect(bytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES)
    expect(Array.from(row).length).toBeLessThanOrEqual(ROW_MAX_CHARS)
  })

  it('marks breakthrough chats with an ASCII "+" before any flag', () => {
    expect(inboxRow({ ...chat('Dana', 1), breakthrough: true })).toBe('+ Dana · 1')
    expect(inboxRow({ ...chat('Ops', 3), flag: '!', breakthrough: true })).toBe('+! Ops · 3')
    const row = inboxRow({ ...chat('Рабочая группа по проекту и всё такое прочее ещё', 12), flag: '★', breakthrough: true })
    expect(row.startsWith('+★ ')).toBe(true)
    expect(bytes(row)).toBeLessThanOrEqual(ROW_MAX_BYTES)
    expect(Array.from(row).length).toBeLessThanOrEqual(ROW_MAX_CHARS)
  })

  it('marks chats kept for later, and keeps the mark when the title is cut', () => {
    expect(inboxRow({ ...chat('Alice'), later: true })).toBe('Alice · later')
    expect(inboxRow({ ...chat('Alice', 2), later: true })).toBe('Alice · 2 · later')
    const row = inboxRow({ ...chat('A very long group title that keeps going and going and going', 0), later: true })
    expect(row.endsWith('… · later')).toBe(true)
    expect(Array.from(row).length).toBeLessThanOrEqual(ROW_MAX_CHARS)
  })

  it('caps big counts and the number of rows', () => {
    expect(inboxRow(chat('Busy', 12345))).toBe('Busy · 999+')
    expect(inboxRows(Array.from({ length: 30 }, (_, i) => chat(`c${i}`)))).toHaveLength(LIST_MAX_ITEMS)
  })
})

describe('header and footer', () => {
  it('summarises totals', () => {
    expect(headerText({ unread: 3, chats: 2 })).toBe('TapBack · 3 new in 2 chats')
    expect(headerText({ unread: 1, chats: 1 })).toBe('TapBack · 1 new in 1 chat')
    expect(headerText({ unread: 0, chats: 0 })).toBe('TapBack · all caught up')
    expect(headerText(null)).toBe('TapBack')
  })

  it('counts chats kept for later instead of saying all caught up', () => {
    expect(headerText({ unread: 0, chats: 0 }, undefined, 2)).toBe('TapBack · 2 for later')
    expect(headerText({ unread: 3, chats: 2 }, undefined, 1)).toBe('TapBack · 3 new in 2 chats · 1 later')
    const inbox = { chats: [{ ...chat('A'), later: true as const }, chat('B')], totals: { unread: 0, chats: 0 } }
    expect(inboxHeader(inbox)).toBe('TapBack · 1 for later')
    expect(inboxHeader(null)).toBe('TapBack')
  })

  it('says when quiet hours are on', () => {
    expect(headerText({ unread: 3, chats: 2 }, { active: true, until: '08:00' })).toBe('Quiet until 08:00 · 3 new')
    expect(headerText({ unread: 0, chats: 0 }, { active: true, until: '08:00' })).toBe('Quiet until 08:00')
    expect(headerText({ unread: 3, chats: 2 }, { active: false, until: '08:00' })).toBe('TapBack · 3 new in 2 chats')
  })

  it('says when offline', () => {
    expect(footerText('offline', false)).toBe('Offline · retrying…')
    expect(footerText('online', true)).toContain('Refresh')
    expect(footerText('online', false)).toBe('Double-tap to exit')
  })

  it('keeps the intro wording the Telegram API terms ask for', () => {
    expect(INTRO_TEXT.split('\n').slice(0, 2)).toEqual([
      'TapBack',
      'Unofficial Telegram client · uses the Telegram API',
    ])
    expect(INTRO_TEXT).not.toContain('✓')
    expect(INTRO_TEXT_HOSTED.split('\n').slice(0, 2)).toEqual(INTRO_TEXT.split('\n').slice(0, 2))
  })
})

describe('planInbox', () => {
  const list = { body: 'list' as const, rows: ['A · 1', 'B'] }

  it('builds the first page and body changes', () => {
    expect(planInbox(null, null, true)).toBe('rebuild')
    expect(planInbox({ body: 'connecting', rows: [] }, ['A'], false)).toBe('rebuild')
    expect(planInbox(list, [], false)).toBe('rebuild')
  })

  it('never rebuilds a focused list unless the user re-entered', () => {
    expect(planInbox(list, ['A · 2', 'B'], false)).toBe('stale')
    expect(planInbox(list, ['A · 2', 'B'], true)).toBe('rebuild')
  })

  it('does nothing when nothing changed', () => {
    expect(planInbox(list, ['A · 1', 'B'], true)).toBe('same')
    expect(planInbox({ body: 'empty', rows: [] }, [], false)).toBe('same')
  })
})

describe('inbox rows by width', () => {
  const enc = new TextEncoder()
  it('keeps the count on the row and stays within the byte cap for any mix of letters', () => {
    for (const title of ['A'.repeat(120), 'ж'.repeat(20) + 'm'.repeat(18), 'W'.repeat(60), 'Привет '.repeat(10)]) {
      const row = inboxRow({ id: '1', title, kind: 'user', unread: 1500 })
      expect(row.endsWith(' · 999+')).toBe(true)
      expect(enc.encode(row).length).toBeLessThanOrEqual(ROW_MAX_BYTES)
      expect(textWidth(row)).toBeLessThanOrEqual(ROW_UNITS)
    }
  })

  it('fitRow leaves short text alone and adds one "…" when it cuts', () => {
    expect(fitRow('Alice', 55, 63, 50)).toBe('Alice')
    const cut = fitRow('m'.repeat(60), 55, 63, 20)
    expect(cut.endsWith('…') && !cut.endsWith('……')).toBe(true)
  })
})
