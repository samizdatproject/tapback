import { describe, expect, it } from 'vitest'
import { LINE_UNITS, fitWidth, glassesText, safeSlice, textWidth, wrapText } from './text'

describe('width model', () => {
  it('treats narrow, wide and non-Latin characters differently', () => {
    expect(textWidth('iiii')).toBeLessThan(textWidth('aaaa'))
    expect(textWidth('WWWW')).toBeGreaterThan(textWidth('aaaa'))
    expect(textWidth('漢字')).toBeCloseTo(4.6)
  })

  it('stays under the line limits seen in the simulator', () => {
    // The firmware wrapped 38 "W", 26 CJK characters and about 50 digits.
    expect(textWidth('W'.repeat(38))).toBeGreaterThan(LINE_UNITS)
    expect(textWidth('你'.repeat(25))).toBeGreaterThan(LINE_UNITS)
    expect(textWidth('0'.repeat(50))).toBeGreaterThan(LINE_UNITS)
  })
})

describe('wrapText', () => {
  it('wraps on words and keeps every line within the budget', () => {
    const text = 'Can you join the investor call at 3? Need you for the token-unlock slide, and bring the numbers.'
    const lines = wrapText(text)
    expect(lines.length).toBeGreaterThan(1)
    for (const l of lines) expect(textWidth(l)).toBeLessThanOrEqual(LINE_UNITS)
    expect(lines.join(' ')).toBe(text)
  })

  it('splits words longer than a line', () => {
    const lines = wrapText('e'.repeat(130), 52)
    expect(lines.map(l => l.length)).toEqual([52, 52, 26])
  })

  it('keeps runs of wide Cyrillic off the edge (the simulator wrapped 43 "ж" and 36 "Ж")', () => {
    expect(textWidth('ж'.repeat(43))).toBeGreaterThan(56)
    expect(textWidth('Ж'.repeat(36))).toBeGreaterThan(56)
    expect(textWidth('о'.repeat(45))).toBeLessThanOrEqual(LINE_UNITS)
  })

  it('keeps a run of wider letters off the edge (the simulator wrapped 52 "x")', () => {
    expect(wrapText('x'.repeat(130), LINE_UNITS).every(l => l.length < 52)).toBe(true)
  })

  it('keeps paragraph breaks', () => {
    expect(wrapText('one\ntwo')).toEqual(['one', 'two'])
  })
})

describe('fitWidth', () => {
  it('cuts with an ellipsis only when needed', () => {
    expect(fitWidth('short', 52)).toBe('short')
    const cut = fitWidth('a'.repeat(80), 52)
    expect(cut.endsWith('…')).toBe(true)
    expect(textWidth(cut)).toBeLessThanOrEqual(52)
  })
})

describe('glassesText', () => {
  it('drops emoji, skin tones, flags, joiners and variation selectors', () => {
    expect(glassesText('Team 🚀 chat')).toBe('Team chat')
    expect(glassesText('👍🏽 ok')).toBe(' ok')
    expect(glassesText('Family 👨‍👩‍👧 trip 🇩🇪')).toBe('Family trip ')
    expect(glassesText('☀️ sunny ❤️')).toBe(' sunny ')
  })

  it('drops bidi marks, zero-width characters and control characters, keeps newlines', () => {
    expect(glassesText('\u200fسلام\u200e dünya\u202e')).toBe('سلام dünya')
    expect(glassesText('a\u200bb\ufeffc\u0007d')).toBe('abcd')
    expect(glassesText('one\ntwo\tthree')).toBe('one\ntwo three')
  })

  it("keeps TapBack's own marks and real text in any script", () => {
    expect(glassesText('★ ● ▼ ▲ · … ━')).toBe('★ ● ▼ ▲ · … ━')
    expect(glassesText('漢字 Привет שלום ©')).toBe('漢字 Привет שלום ©')
  })
})

describe('safeSlice', () => {
  it('never splits a surrogate pair', () => {
    expect(safeSlice('ab😀', 3)).toBe('ab')
    expect(safeSlice('ab😀', 4)).toBe('ab😀')
    expect(safeSlice('abc', 2)).toBe('ab')
  })
})
