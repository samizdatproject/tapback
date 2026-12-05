import { INTRO_TEXT } from './format'
import type { Page } from './manager'

/** Root page until the phone screen has paired (or, hosted, signed in). Never blank. */
export function introPage(text = INTRO_TEXT): Page {
  return {
    id: 'intro',
    texts: [{ name: 'intro', x: 0, y: 0, w: 576, h: 288, content: text, capture: true }],
  }
}
