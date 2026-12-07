import { describe, expect, it, vi } from 'vitest'
import type { EvenAppBridge } from '@evenrealities/even_hub_sdk'
import { ScreenManager, type Page } from './manager'

const page: Page = { id: 'intro', texts: [{ name: 'intro', x: 0, y: 0, w: 576, h: 288, content: 'hi 😀', capture: true }] }

function bridge(create: number, rebuild: boolean[]) {
  return {
    createStartUpPageContainer: vi.fn(async () => create),
    rebuildPageContainer: vi.fn(async () => rebuild.shift() ?? true),
  }
}

describe('ScreenManager', () => {
  it('takes over the glasses page with a rebuild when the startup page already exists', async () => {
    const b = bridge(1, [true])
    const problems: string[] = []
    const screens = new ScreenManager(b as unknown as EvenAppBridge, p => problems.push(p))
    await expect(screens.show(page)).resolves.toBe(true)
    expect(b.rebuildPageContainer).toHaveBeenCalledTimes(1)
    expect(problems).toEqual([])
  })

  it('tries a create again on the next page when neither worked', async () => {
    const b = bridge(1, [false])
    const problems: string[] = []
    const screens = new ScreenManager(b as unknown as EvenAppBridge, p => problems.push(p))
    await expect(screens.show(page)).resolves.toBe(false)
    expect(problems[0]).toContain('could not be created')
    await screens.show(page)
    expect(b.createStartUpPageContainer).toHaveBeenCalledTimes(2)
  })
})
