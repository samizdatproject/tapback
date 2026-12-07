import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpError, Link, api, backoffDelay, normaliseBase, parseServerMsg, wsUrl } from './net'

describe('backoffDelay', () => {
  it('doubles from 1 s and caps at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(n => backoffDelay(n))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ])
  })

  it('never goes below the base', () => {
    expect(backoffDelay(-3)).toBe(1000)
  })
})

describe('urls', () => {
  it('derives the WebSocket URL', () => {
    expect(wsUrl('http://localhost:8787')).toBe('ws://localhost:8787/ws')
    expect(wsUrl('https://tb.example.org')).toBe('wss://tb.example.org/ws')
  })

  it('normalises a typed backend URL', () => {
    expect(normaliseBase(' http://localhost:8787/ ')).toBe('http://localhost:8787')
    expect(() => normaliseBase('ftp://x')).toThrow()
    expect(() => normaliseBase('not a url')).toThrow()
  })
})

describe('parseServerMsg', () => {
  it('keeps the later and breakthrough marks only when they are true', () => {
    const msg = parseServerMsg(
      JSON.stringify({
        type: 'inbox',
        chats: [
          { id: 1, title: 'Dana', kind: 'user', unread: 0, later: true, breakthrough: false },
          { id: 2, title: 'Ops', kind: 'group', unread: 2, flag: '!', later: false, breakthrough: true },
        ],
        totals: { unread: 2, chats: 1 },
      }),
    )
    expect(msg?.type === 'inbox' && msg.chats).toEqual([
      { id: '1', title: 'Dana', kind: 'user', unread: 0, later: true },
      { id: '2', title: 'Ops', kind: 'group', unread: 2, flag: '!', breakthrough: true },
    ])
  })

  it('parses a translation and drops malformed items', () => {
    const msg = parseServerMsg(
      JSON.stringify({
        type: 'translation',
        chatId: 42,
        lang: 'es',
        items: [{ id: 7, text: 'Hola' }, { id: '8', text: 'x' }, { id: 9 }, null],
      }),
    )
    expect(msg).toEqual({ type: 'translation', chatId: '42', lang: 'es', items: [{ id: 7, text: 'Hola' }] })
    expect(parseServerMsg(JSON.stringify({ type: 'translation', items: [] }))).toBeNull()
  })

  it('parses the result of "later"', () => {
    expect(parseServerMsg(JSON.stringify({ type: 'later', chatId: 42, ok: true }))).toEqual({
      type: 'later',
      chatId: '42',
      ok: true,
    })
    expect(parseServerMsg(JSON.stringify({ type: 'later', ok: true }))).toBeNull()
  })

  it('parses an inbox and coerces ids to strings', () => {
    const msg = parseServerMsg(
      JSON.stringify({
        type: 'inbox',
        chats: [{ id: 42, title: 'Acme Work', kind: 'group', unread: 2 }],
        totals: { unread: 2, chats: 1 },
      }),
    )
    expect(msg).toEqual({
      type: 'inbox',
      chats: [{ id: '42', title: 'Acme Work', kind: 'group', unread: 2 }],
      totals: { unread: 2, chats: 1 },
    })
  })

  it('parses an error', () => {
    expect(parseServerMsg('{"type":"error","code":"auth","human":"Bad token"}')).toEqual({
      type: 'error',
      code: 'auth',
      human: 'Bad token',
    })
  })

  it('ignores unknown types, bad JSON and binary frames', () => {
    expect(parseServerMsg('{"type":"later"}')).toBeNull()
    expect(parseServerMsg('nope')).toBeNull()
    expect(parseServerMsg(new ArrayBuffer(4))).toBeNull()
  })
})

describe('parse day-5 fields', () => {
  it('reads the flag, readMaxId and stt id', () => {
    const inbox = parseServerMsg('{"type":"inbox","chats":[{"id":1,"title":"A","kind":"group","unread":2,"flag":"!"},{"id":2,"title":"B","kind":"user","unread":0,"flag":""}],"totals":{}}')
    expect(inbox?.type === 'inbox' && inbox.chats.map(c => c.flag)).toEqual(['!', undefined])
    const card = parseServerMsg('{"type":"card","chat":{"id":1,"title":"A","kind":"user"},"msgs":[],"readMaxId":42}')
    expect(card?.type === 'card' && card.readMaxId).toBe(42)
    const vip = parseServerMsg('{"type":"inbox","chats":[{"id":1,"title":"A","kind":"group","unread":1,"flag":"★"}],"totals":{},"quiet":{"active":true,"until":"08:00"}}')
    expect(vip?.type === 'inbox' && [vip.chats[0].flag, vip.quiet]).toEqual(['★', { active: true, until: '08:00' }])
    expect(parseServerMsg('{"type":"stt","id":"d1","text":" hi ","human":""}')).toEqual({ type: 'stt', id: 'd1', text: 'hi', human: '' })
  })
})

describe('glasses text from the server', () => {
  it('drops emoji and invisible marks from titles, names and messages', () => {
    const card = parseServerMsg(
      JSON.stringify({
        type: 'card',
        chat: { id: 1, title: '🚀 Launch\u200f', kind: 'group' },
        msgs: [
          { id: 1, sender: 'Dana 🌸', time: '14:01', text: 'ship it 🎉', mine: false },
          { id: 2, sender: 'Sam', time: '14:02', text: '🎉🎉', mine: false },
          { id: 3, sender: 'Sam', time: '14:03', text: '', mine: false },
        ],
        replyTo: { id: 1, sender: 'Dana 🌸', text: 'ship it 🎉' },
      }),
    )
    expect(card?.type === 'card' && [card.chat.title, card.msgs.map(m => [m.sender, m.text]), card.replyTo]).toEqual([
      ' Launch',
      [['Dana ', 'ship it '], ['Sam', '[emoji]'], ['Sam', '']],
      { id: 1, sender: 'Dana ', text: 'ship it ' },
    ])
  })
})

describe('HTTP requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  const json = (body: unknown, status = 200) =>
    ({ ok: status < 400, status, statusText: '', json: async () => body }) as unknown as Response

  it('retries a safe call once when the server is unreachable', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(json({ chats: [] }))
    vi.stubGlobal('fetch', fetch)
    const out = api.chats('https://x', 't')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(out).resolves.toEqual({ chats: [] })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('never retries a sign-in, and says when the server timed out', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn((_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted')))),
    )
    vi.stubGlobal('fetch', fetch)
    const out = api.signinStart('https://x', '+447700900123').catch(e => e)
    await vi.advanceTimersByTimeAsync(31_000)
    const err = await out
    expect(err).toBeInstanceOf(HttpError)
    expect((err as HttpError).timedOut).toBe(true)
    expect((err as HttpError).message).toContain("didn't answer in time")
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('turns a page that is not JSON (a captive portal) into a readable error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => JSON.parse('<html>') }))
    await expect(api.getSettings('https://x', 't')).rejects.toThrow('unexpected answer')
  })
})

describe('Link and a revoked device', () => {
  class FakeSocket {
    static OPEN = 1
    static last: FakeSocket
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((ev: { data: unknown }) => void) | null = null
    onclose: ((ev: { code: number }) => void) | null = null
    sent: unknown[] = []
    constructor(readonly url: string) {
      FakeSocket.last = this
    }
    send(d: unknown) {
      this.sent.push(d)
    }
    close() {}
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('close code 4401 stops retrying and reports unpaired', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const events: string[] = []
    const link = new Link('ws://x/ws', 't', { message: () => {}, status: s => events.push(s), unpaired: () => events.push('unpaired') })
    link.start()
    const first = FakeSocket.last
    first.onclose?.({ code: 4401 })
    vi.advanceTimersByTime(60_000)
    expect(events).toEqual(['connecting', 'unpaired'])
    expect(FakeSocket.last).toBe(first) // no reconnect
  })

  it('wake after a suspend: reconnects at once instead of waiting out the backoff, with the same token', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const link = new Link('ws://x/ws', 'tok', { message: () => {}, status: () => {}, unpaired: () => {} })
    link.start()
    for (let i = 0; i < 4; i++) FakeSocket.last.onclose?.({ code: 1006 }) // backoff now 16 s
    const waiting = FakeSocket.last
    link.wake()
    const fresh = FakeSocket.last
    expect(fresh).not.toBe(waiting)
    fresh.readyState = 1
    fresh.onopen?.()
    expect(fresh.sent).toEqual([JSON.stringify({ type: 'hello', token: 'tok' })])
    link.stop()
  })

  it('wake with a socket that looks open: probes it, and replaces it if nothing answers', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const link = new Link('ws://x/ws', 'tok', { message: () => {}, status: () => {}, unpaired: () => {} })
    link.start()
    const ws = FakeSocket.last
    ws.readyState = 1
    ws.onopen?.()
    ws.onmessage?.({ data: '{"type":"inbox","chats":[],"totals":{}}' })
    link.wake()
    expect(ws.sent.at(-1)).toBe(JSON.stringify({ type: 'open_inbox' }))
    ws.onmessage?.({ data: '{"type":"inbox","chats":[],"totals":{}}' }) // alive
    vi.advanceTimersByTime(10_000)
    expect(FakeSocket.last).toBe(ws)
    link.wake() // after a suspend: the socket is silently dead
    vi.advanceTimersByTime(5000)
    expect(FakeSocket.last).not.toBe(ws)
    link.stop()
  })

  it('reconnect replaces the socket at once, and does nothing once stopped', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const link = new Link('ws://x/ws', 'tok', { message: () => {}, status: () => {}, unpaired: () => {} })
    link.start()
    const first = FakeSocket.last
    link.reconnect()
    expect(FakeSocket.last).not.toBe(first)
    link.stop()
    const last = FakeSocket.last
    link.reconnect()
    expect(FakeSocket.last).toBe(last)
  })

  it('wake does nothing once stopped', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const link = new Link('ws://x/ws', 'tok', { message: () => {}, status: () => {}, unpaired: () => {} })
    link.start()
    FakeSocket.last.onclose?.({ code: 1006 })
    link.stop()
    const last = FakeSocket.last
    link.wake()
    vi.advanceTimersByTime(60_000)
    expect(FakeSocket.last).toBe(last)
  })

  it('other closes keep retrying', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const link = new Link('ws://x/ws', 't', { message: () => {}, status: () => {}, unpaired: () => {} })
    link.start()
    const first = FakeSocket.last
    first.onclose?.({ code: 1006 })
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.last).not.toBe(first)
    link.stop()
  })

  it('gives up on a socket that never answers and connects again', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const events: string[] = []
    const link = new Link('ws://x/ws', 't', { message: () => {}, status: s => events.push(s), unpaired: () => {} })
    link.start()
    const stuck = FakeSocket.last // never opens
    vi.advanceTimersByTime(20_000)
    expect(events).toEqual(['connecting', 'offline'])
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.last).not.toBe(stuck)
    link.stop()
  })

  it('gives an open socket longer for its first inbox (the server may be starting the account)', () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
    const link = new Link('ws://x/ws', 't', { message: () => {}, status: () => {}, unpaired: () => {} })
    link.start()
    const ws = FakeSocket.last
    ws.readyState = 1
    ws.onopen?.()
    vi.advanceTimersByTime(30_000)
    expect(FakeSocket.last).toBe(ws) // past the connect timeout, still waiting
    vi.advanceTimersByTime(15_000)
    vi.advanceTimersByTime(1000)
    expect(FakeSocket.last).not.toBe(ws)
    link.stop()
  })
})
