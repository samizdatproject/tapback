import { glassesText } from './screens/text'

export const DEFAULT_BACKEND = 'http://localhost:8787'

export type ChatKind = 'user' | 'group' | 'channel'
export interface InboxChat {
  id: string
  title: string
  kind: ChatKind
  unread: number
  /** "!" mention or urgent word, "★" message from a VIP sender (the server sorts these first). */
  flag?: '!' | '★' | ''
  /** Marked unread in Telegram ("Later", or "Mark as unread" on the phone). */
  later?: true
  /** Not picked, but let through: a VIP's private chat or a group that mentions you. */
  breakthrough?: true
}
export interface Chat extends InboxChat {
  picked: boolean
}
export interface Totals {
  unread: number
  chats: number
}
export interface Inbox {
  chats: InboxChat[]
  totals: Totals
  /** Quiet hours: the glasses show counts only and never move on by themselves. */
  quiet?: { active: boolean; until: string }
}

/** Triage settings, edited on the phone screen. */
export interface Settings {
  vip: string[]
  keywords: string[]
  quiet: { enabled: boolean; start: string; end: string }
  /** Let VIPs and @mentions through from chats that aren't picked (off by default). */
  breakthrough?: boolean
  /** ISO 639-1 code (two lowercase letters) for "Translate" on a card, done by Telegram itself. Default "en". */
  translate_to?: string
}

export interface CardMsg {
  id: number
  sender: string
  time: string
  text: string
  mine: boolean
}
export interface Card {
  chat: { id: string; title: string; kind: ChatKind }
  /** Oldest → newest, at most 3. */
  msgs: CardMsg[]
  replyTo: { id: number; sender: string; text: string } | null
  suggestions: string[]
  /** Unread count before the card was shown. */
  newCount: number
  /** Unread messages not shown (read by Telegram's high-water mark once this card is shown). */
  earlier: number
  /** Send back in card_shown once the card is on the glasses; null when there is nothing to mark read. */
  readMaxId: number | null
}
export type SentMsg = { clientMsgId: string } & ({ ok: true; at: string } | { ok: false; human: string })
/** Speech-to-text result; empty `text` comes with a `human` reason. */
export interface SttMsg {
  /** Echo of the audio_begin id, so a late result can't land in a newer dictation. */
  id: string
  text: string
  human: string
}
export interface DigestPost {
  id: number
  text: string
  views: number
  reactions: number
}
export interface Sponsored {
  randomId: string
  label: string
  title: string
  text: string
  button: string
  sponsorInfo: string
  additionalInfo: string
}
export interface DigestChannel {
  id: string
  title: string
  newCount: number
  /** Nothing new: `top` holds the best of the last 24 h instead. */
  recent: boolean
  top: DigestPost[]
  /** Highest new post id, for digest_done; null when there is nothing to mark read. */
  maxId: number | null
  sponsored: Sponsored | null
}
/** Telegram's own translation of a card's messages; messages without text are left out. */
export interface Translation {
  chatId: string
  items: { id: number; text: string }[]
  lang: string
}
export interface ServerError {
  code: string
  human: string
  /** The request type this error answers, and its chat or channel. */
  for?: string
  chatId?: string
}

/** Server → client. New members also need a case in parseServerMsg. */
export type ServerMsg =
  | ({ type: 'inbox' } & Inbox)
  | ({ type: 'card' } & Card)
  | ({ type: 'sent' } & SentMsg)
  | ({ type: 'stt' } & SttMsg)
  | { type: 'digest'; channels: DigestChannel[] }
  | { type: 'later'; chatId: string; ok: true }
  | ({ type: 'translation' } & Translation)
  | ({ type: 'error' } & ServerError)
/** Client → server. */
export type ClientMsg =
  | { type: 'hello'; token: string }
  | { type: 'open_inbox' }
  | { type: 'open_chat'; chatId: string }
  | { type: 'send'; chatId: string; replyTo: number | null; text?: string; reaction?: string; clientMsgId: string }
  | { type: 'mute'; chatId: string; minutes: number }
  | { type: 'snooze'; chatId: string; minutes: number }
  | { type: 'later'; chatId: string }
  | { type: 'translate'; chatId: string; ids: number[] }
  | { type: 'audio_begin'; id: string }
  | { type: 'audio_end' }
  | { type: 'audio_cancel' }
  | { type: 'digest_open' }
  | { type: 'digest_done'; channelId: string; maxId: number }
  | { type: 'card_shown'; chatId: string; maxId: number }
  | { type: 'sponsored_viewed'; randomId: string }

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : v == null ? fallback : String(v))
/** Text the glasses will show (titles, names, messages): emoji and invisible marks dropped. */
const txt = (v: unknown, fallback = ''): string => {
  const raw = str(v, fallback)
  const clean = glassesText(raw)
  return clean.trim() || !raw.trim() ? clean : '[emoji]'
}
const rec = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

function parseChat(raw: unknown): InboxChat | null {
  const c = rec(raw)
  if (!c || c.id === undefined || c.id === null) return null
  const kind = c.kind === 'group' || c.kind === 'channel' ? c.kind : 'user'
  const chat: InboxChat = { id: String(c.id), title: glassesText(str(c.title)), kind, unread: num(c.unread) }
  if (c.flag === '!' || c.flag === '★') chat.flag = c.flag
  if (c.later === true) chat.later = true
  if (c.breakthrough === true) chat.breakthrough = true
  return chat
}

function parseCard(msg: Record<string, unknown>): Card | null {
  const chat = parseChat(msg.chat)
  if (!chat) return null
  const msgs = (Array.isArray(msg.msgs) ? msg.msgs : []).flatMap((raw): CardMsg[] => {
    const m = rec(raw)
    return m ? [{ id: num(m.id), sender: glassesText(str(m.sender)), time: str(m.time), text: txt(m.text), mine: m.mine === true }] : []
  })
  const r = rec(msg.replyTo)
  return {
    chat: { id: chat.id, title: chat.title, kind: chat.kind },
    msgs,
    replyTo: r ? { id: num(r.id), sender: glassesText(str(r.sender)), text: txt(r.text) } : null,
    suggestions: Array.isArray(msg.suggestions) ? msg.suggestions.map(s => str(s)).filter(Boolean) : [],
    newCount: num(msg.newCount),
    earlier: num(msg.earlier),
    readMaxId: typeof msg.readMaxId === 'number' && Number.isInteger(msg.readMaxId) ? msg.readMaxId : null,
  }
}

function parseChannel(raw: unknown): DigestChannel[] {
  const c = rec(raw)
  if (!c || c.id == null) return []
  const s = rec(c.sponsored)
  return [
    {
      id: String(c.id),
      title: glassesText(str(c.title)),
      newCount: num(c.newCount),
      recent: c.recent === true,
      top: (Array.isArray(c.top) ? c.top : []).flatMap((p): DigestPost[] => {
        const r = rec(p)
        return r ? [{ id: num(r.id), text: txt(r.text), views: num(r.views), reactions: num(r.reactions) }] : []
      }),
      maxId: typeof c.maxId === 'number' && Number.isInteger(c.maxId) ? c.maxId : null,
      sponsored:
        s && s.randomId
          ? {
              randomId: str(s.randomId),
              label: glassesText(str(s.label, 'Sponsored')),
              title: glassesText(str(s.title)),
              text: glassesText(str(s.text)),
              button: glassesText(str(s.button)),
              sponsorInfo: glassesText(str(s.sponsorInfo)),
              additionalInfo: glassesText(str(s.additionalInfo)),
            }
          : null,
    },
  ]
}

/** Pure: a WebSocket text frame in, a typed message (or null to ignore) out. */
export function parseServerMsg(data: unknown): ServerMsg | null {
  if (typeof data !== 'string') return null // binary frames are not used yet
  let msg: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(data)
    if (typeof parsed !== 'object' || parsed === null) return null
    msg = parsed as Record<string, unknown>
  } catch {
    return null
  }
  switch (msg.type) {
    case 'inbox': {
      const chats = Array.isArray(msg.chats)
        ? msg.chats.map(parseChat).filter((c): c is InboxChat => c !== null)
        : []
      const t = (msg.totals ?? {}) as Record<string, unknown>
      const q = rec(msg.quiet)
      return {
        type: 'inbox',
        chats,
        totals: { unread: num(t.unread), chats: num(t.chats) },
        ...(q ? { quiet: { active: q.active === true, until: str(q.until) } } : {}),
      }
    }
    case 'card': {
      const card = parseCard(msg)
      return card && { type: 'card', ...card }
    }
    case 'sent': {
      const clientMsgId = str(msg.clientMsgId)
      if (!clientMsgId) return null
      return msg.ok === true
        ? { type: 'sent', clientMsgId, ok: true, at: str(msg.at) }
        : { type: 'sent', clientMsgId, ok: false, human: glassesText(str(msg.human, 'Not sent')) }
    }
    case 'stt':
      // The dictated text is what gets sent, so it stays as transcribed.
      return { type: 'stt', id: str(msg.id), text: str(msg.text).trim(), human: glassesText(str(msg.human, "Didn't catch that")) }
    case 'digest':
      return { type: 'digest', channels: (Array.isArray(msg.channels) ? msg.channels : []).flatMap(parseChannel) }
    case 'later': {
      const chatId = str(msg.chatId)
      return chatId && msg.ok === true ? { type: 'later', chatId, ok: true } : null
    }
    case 'translation': {
      const chatId = str(msg.chatId)
      const items = (Array.isArray(msg.items) ? msg.items : []).flatMap(raw => {
        const r = rec(raw)
        return r && typeof r.id === 'number' && typeof r.text === 'string' ? [{ id: r.id, text: txt(r.text) }] : []
      })
      return chatId ? { type: 'translation', chatId, items, lang: str(msg.lang) } : null
    }
    case 'error': {
      const err: ServerError = { code: str(msg.code), human: glassesText(str(msg.human, 'Server error')) }
      if (typeof msg.for === 'string') err.for = msg.for
      if (msg.chatId != null && msg.chatId !== '') err.chatId = String(msg.chatId)
      return { type: 'error', ...err }
    }
    default:
      return null
  }
}

/** Reconnect delay for the n-th consecutive failure (0-based): 1, 2, 4, 8, 16, 30, 30… s. */
export function backoffDelay(attempt: number, baseMs = 1000, maxMs = 30_000): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt))
}

/** Trims and validates a backend base URL; throws on anything not http(s). */
export function normaliseBase(input: string): string {
  const url = new URL(input.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Use an http:// or https:// URL')
  return url.origin + url.pathname.replace(/\/+$/, '')
}

export function wsUrl(base: string): string {
  return base.replace(/^http/, 'ws') + '/ws'
}

// ---- HTTP ----

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** No answer within the timeout (status 0). */
    readonly timedOut = false,
  ) {
    super(message)
  }
}

async function request<T>(
  base: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; timeoutMs?: number; retry?: boolean } = {},
): Promise<T> {
  try {
    return await requestOnce<T>(base, path, opts)
  } catch (err) {
    // One more try, only for calls that are safe to repeat, when the server was unreachable or
    // briefly unavailable (a phone waking up, nginx while the backend restarts). Not on a timeout:
    // the server may still be working on the first one.
    if (!opts.retry || !(err instanceof HttpError) || !RETRY_STATUS.has(err.status) || err.timedOut) throw err
    await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
    return requestOnce<T>(base, path, opts)
  }
}

const RETRY_STATUS = new Set([0, 502, 503, 504])
const RETRY_DELAY_MS = 1500
const DEFAULT_TIMEOUT_MS = 15_000
/** Calls that wait on Telegram (a cold account start, dialogs, a flood wait of up to 15 s). */
const TELEGRAM_TIMEOUT_MS = 30_000

async function requestOnce<T>(
  base: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; timeoutMs?: number },
): Promise<T> {
  const ctrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const headers: Record<string, string> = {}
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const noAnswer = () =>
    timedOut
      ? new HttpError(0, "The TapBack server didn't answer in time. Check your connection and try again.", true)
      : new HttpError(0, `Can't reach the TapBack server at ${base}. Check your connection and try again.`)
  try {
    let res: Response
    try {
      res = await fetch(base + path, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: ctrl.signal,
      })
    } catch {
      throw noAnswer()
    }
    if (!res.ok) {
      // FastAPI puts the reason in `detail`; show it when it is plain text.
      const detail = await res.json().then(
        (b: unknown) => (typeof rec(b)?.detail === 'string' ? (rec(b)?.detail as string) : ''),
        () => '',
      )
      throw new HttpError(res.status, detail || `Server said ${res.status} ${res.statusText}`.trim())
    }
    try {
      return (await res.json()) as T // the timeout covers the body too
    } catch {
      if (timedOut) throw noAnswer()
      // e.g. a captive portal's HTML page on hotel or airport Wi-Fi
      throw new HttpError(0, 'The TapBack server sent an unexpected answer. Check your connection and try again.')
    }
  } finally {
    clearTimeout(timer)
  }
}

export const api = {
  healthz: (base: string) => request<{ ok: boolean; tagline: string }>(base, '/healthz'),
  pair: (base: string, code: string) =>
    request<{ token: string }>(base, '/pair', { method: 'POST', body: { code } }),
  // GET and PUT here are safe to repeat, so they get one retry; sign-in and logout never do.
  chats: (base: string, token: string) =>
    request<{ chats: Chat[] }>(base, '/chats', { token, timeoutMs: TELEGRAM_TIMEOUT_MS, retry: true }),
  putPicked: (base: string, token: string, chatIds: string[]) =>
    request<{ ok: boolean }>(base, '/picked', { method: 'PUT', token, body: { chatIds }, timeoutMs: TELEGRAM_TIMEOUT_MS, retry: true }),
  getSettings: (base: string, token: string) => request<Settings>(base, '/settings', { token, timeoutMs: TELEGRAM_TIMEOUT_MS, retry: true }),
  /** 400 with a human `detail` when the server rejects a value. */
  putSettings: (base: string, token: string, settings: Settings) =>
    request<{ ok: boolean } & Settings>(base, '/settings', { method: 'PUT', token, body: settings, timeoutMs: TELEGRAM_TIMEOUT_MS, retry: true }),
  /** Signs the server out of Telegram and wipes its session (hosted: this account's session and data). */
  logout: (base: string, token: string) =>
    request<{ ok: boolean }>(base, '/logout', { method: 'POST', token, timeoutMs: TELEGRAM_TIMEOUT_MS }),
  // Hosted sign-in. Telegram round trips can be slow, and a timed-out start still uses one of the
  // few starts an hour the server allows, so these wait longer than other calls.
  signinStart: (base: string, phone: string) =>
    request<{ loginId: string }>(base, '/signin/start', { method: 'POST', body: { phone }, timeoutMs: SIGNIN_TIMEOUT_MS }),
  signinCode: (base: string, loginId: string, code: string) =>
    request<SignInResult>(base, '/signin/code', { method: 'POST', body: { loginId, code }, timeoutMs: SIGNIN_TIMEOUT_MS }),
  signinPassword: (base: string, loginId: string, password: string) =>
    request<SignInResult>(base, '/signin/password', { method: 'POST', body: { loginId, password }, timeoutMs: SIGNIN_TIMEOUT_MS }),
}

const SIGNIN_TIMEOUT_MS = 30_000
/** A device token once signed in, or a request for the two-step verification password. */
export type SignInResult = { token: string } | { needPassword: true }

// ---- WebSocket ----

export type LinkStatus = 'connecting' | 'online' | 'offline'

export interface LinkHandlers {
  message(msg: ServerMsg): void
  status(status: LinkStatus): void
  /** The server revoked this device (close code 4401): stop and pair again. */
  unpaired(): void
}

const CLOSE_UNPAIRED = 4401
const PROBE_MS = 5000 // after a wake, an open socket must answer within this or it is replaced
/** A socket must open within this; a hung connect (captive portal, half-open mobile link) can take minutes to fail. */
const CONNECT_TIMEOUT_MS = 20_000
/** An open socket must bring its first inbox within this (the server may start the account and wait out a flood wait). */
const FIRST_REPLY_TIMEOUT_MS = 45_000

/**
 * One live connection to the backend. Every (re)connect sends `hello`, and the
 * server answers with a fresh inbox, so state is fully resynced each time.
 */
export class Link {
  private ws: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private attempt = 0
  private online = false
  private running = false
  private probe: ReturnType<typeof setTimeout> | null = null
  private watchdog: ReturnType<typeof setTimeout> | null = null
  private gen = 0 // bumps on every socket; stale sockets' events are ignored

  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly on: LinkHandlers,
  ) {}

  start(): void {
    this.close()
    this.running = true
    this.open()
  }

  stop(): void {
    this.running = false
    this.close()
  }

  /**
   * The app is back (foreground, screen on, network back). After a phone suspend a socket can
   * look open but be dead, and the next retry can be up to 30 s away: reconnect now if not
   * connected, or ask for the inbox and reconnect if no answer comes. Uses the same token.
   */
  wake(): void {
    if (!this.running) return
    if (this.ws?.readyState === WebSocket.OPEN && this.online) {
      if (this.probe || !this.send({ type: 'open_inbox' })) return
      const gen = this.gen
      this.probe = setTimeout(() => {
        this.probe = null
        if (gen !== this.gen) return
        console.log('[tapback] no answer after wake, reconnecting')
        this.reconnectNow()
      }, PROBE_MS)
    } else if (this.timer) {
      this.reconnectNow()
    }
  }

  /** A request went unanswered: replace the socket now (same token, backoff reset). */
  reconnect(): void {
    if (this.running) this.reconnectNow()
  }

  private reconnectNow(): void {
    this.close()
    this.attempt = 0
    this.open()
  }

  private close(): void {
    this.gen++
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.probe) clearTimeout(this.probe)
    this.probe = null
    this.clearWatchdog()
    this.ws?.close()
    this.ws = null
  }

  private clearWatchdog(): void {
    if (this.watchdog) clearTimeout(this.watchdog)
    this.watchdog = null
  }

  send(msg: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(msg))
    return true
  }

  /** Binary frame: raw PCM for a dictation in progress. */
  sendBinary(bytes: Uint8Array): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(bytes)
    return true
  }

  private open(): void {
    const gen = ++this.gen
    this.online = false
    if (this.attempt === 0) this.on.status('connecting') // retries stay 'offline'
    let ws: WebSocket
    try {
      ws = new WebSocket(this.url)
    } catch (err) {
      console.warn('[tapback] websocket', err)
      this.retry(gen)
      return
    }
    this.ws = ws
    // Retry sooner than the OS would give up on a socket that hangs.
    const arm = (ms: number) => {
      this.clearWatchdog()
      this.watchdog = setTimeout(() => {
        this.watchdog = null
        if (gen !== this.gen || this.online) return
        console.log('[tapback] no answer from the server, reconnecting')
        this.retry(gen)
        ws.close()
      }, ms)
    }
    arm(CONNECT_TIMEOUT_MS)
    ws.onopen = () => {
      if (gen !== this.gen) return
      arm(FIRST_REPLY_TIMEOUT_MS)
      this.send({ type: 'hello', token: this.token })
    }
    ws.onmessage = ev => {
      if (gen !== this.gen) return
      if (this.probe) clearTimeout(this.probe) // alive
      this.probe = null
      const msg = parseServerMsg(ev.data)
      if (!msg) return
      // Only a real reply proves the token works; an error-then-close keeps backing off.
      if (msg.type !== 'error' && !this.online) {
        this.online = true
        this.attempt = 0
        this.clearWatchdog()
        this.on.status('online')
      }
      this.on.message(msg)
    }
    ws.onclose = ev => {
      if (gen === this.gen && ev.code === CLOSE_UNPAIRED) {
        this.stop()
        this.on.unpaired()
        return
      }
      this.retry(gen)
    }
  }

  private retry(gen: number): void {
    if (gen !== this.gen) return
    this.gen++
    this.ws = null
    if (this.probe) clearTimeout(this.probe)
    this.probe = null
    this.clearWatchdog()
    this.online = false
    this.on.status('offline')
    const delay = backoffDelay(this.attempt++)
    console.log(`[tapback] offline, retrying in ${delay} ms`)
    this.timer = setTimeout(() => this.open(), delay)
  }
}
