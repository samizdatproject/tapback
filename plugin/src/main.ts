import { AudioInputSource, type EvenAppBridge } from '@evenrealities/even_hub_sdk'
import { connectBridge, type Input } from './bridge'
import { mountCompanion } from './companion'
import {
  DEFAULT_BACKEND,
  HttpError,
  Link,
  api,
  normaliseBase,
  wsUrl,
  type ServerMsg,
} from './net'
import { HOSTED_URL } from './hosted'
import { Glasses } from './screens'
import { INTRO_TEXT_HOSTED } from './screens/format'
import { ScreenManager } from './screens/manager'
import { createStore } from './state'
import { KEY_BACKEND, KEY_SIGNIN, KEY_TOKEN, load, save, useBridgeStorage } from './storage'

const store = createStore({ token: null, base: HOSTED_URL ?? DEFAULT_BACKEND, link: 'offline', inbox: null, notice: '' })
let link: Link | null = null
let glasses: Glasses | null = null

// One handler per server message type.
const onServer: { [K in ServerMsg['type']]: (msg: Extract<ServerMsg, { type: K }>) => void } = {
  inbox: ({ type: _, ...inbox }) => store.set({ inbox }),
  card: ({ type: _, ...card }) => glasses?.onCard(card),
  sent: ({ type: _, ...sent }) => glasses?.onSent(sent),
  stt: ({ type: _, ...stt }) => glasses?.onStt(stt),
  digest: msg => glasses?.onDigest(msg.channels),
  later: () => {}, // the glasses moved on already; a failure arrives as an error
  translation: ({ type: _, ...translation }) => glasses?.onTranslation(translation),
  error: ({ type: _, ...err }) => {
    if (err.code === 'unpaired') {
      void unpair(SIGNED_OUT)
      return
    }
    store.set({ notice: err.human })
    glasses?.onError(err)
  },
}

const LATE_BRIDGE_MS = 30_000

const SIGNED_OUT = HOSTED_URL ? 'The server signed this phone out. Sign in again.' : 'The server signed this device out. Pair again.'
const NOT_PAIRED = HOSTED_URL ? "You're signed out. Sign in again." : 'This device is no longer paired. Pair again.'
const LOGGED_OUT = HOSTED_URL
  ? 'Logged out. Your Telegram session and TapBack data were deleted from the server.'
  : 'Logged out. The server has stopped; run tapback login to use it again.'

function startLink(): void {
  link?.stop()
  link = null
  const { token, base } = store.get()
  if (!token) return
  link = new Link(wsUrl(base), token, {
    message: msg => (onServer[msg.type] as (m: ServerMsg) => void)(msg),
    status: s => store.set({ link: s }),
    unpaired: () => void unpair(SIGNED_OUT),
  })
  link.start()
}

async function unpair(notice: string): Promise<void> {
  link?.stop()
  link = null
  await save(KEY_TOKEN, null)
  store.set({ token: null, inbox: null, link: 'offline', notice })
}

/** Runs an authenticated call; a 401 means the token is gone, so drop back to pairing. */
async function authed<T>(call: (base: string, token: string) => Promise<T>): Promise<T> {
  const { base, token } = store.get()
  if (!token) throw new Error('Not paired.')
  try {
    return await call(base, token)
  } catch (err) {
    if (err instanceof HttpError && err.status === 401) {
      await unpair(NOT_PAIRED)
    }
    throw err
  }
}

function onInput(input: Input): void {
  if (input.kind === 'EXIT') link?.stop()
  else if (input.kind === 'FG_ENTER') link?.wake() // back in front, maybe after the phone slept
  glasses?.input(input)
}

const companion = mountCompanion(document.querySelector<HTMLElement>('#app')!, store, {
  async pair(baseInput, code) {
    const base = normaliseBase(baseInput)
    const { token } = await api.pair(base, code)
    if (!token) throw new Error('The server sent no token.')
    await save(KEY_BACKEND, base)
    await save(KEY_TOKEN, token)
    store.set({ token, base, inbox: null, link: 'connecting', notice: 'Paired.' })
    startLink()
  },
  unpair: () => unpair('Unpaired. This device no longer has a token.'),
  loadChats: async () => (await authed(api.chats)).chats,
  async logout() {
    try {
      await authed(api.logout)
      await unpair(LOGGED_OUT)
    } catch (err) {
      // 502: Telegram's logout failed, but the server still wiped its session and devices.
      if (err instanceof HttpError && err.status === 502) await unpair(err.message)
      else throw err
    }
  },
  loadSettings: () => authed(api.getSettings),
  saveSettings: async settings => {
    const { ok: _, ...saved } = await authed((base, token) => api.putSettings(base, token, settings))
    return saved
  },
  async savePicked(chatIds) {
    await authed((base, token) => api.putPicked(base, token, chatIds))
    glasses?.refresh()
    link?.send({ type: 'open_inbox' })
  },
  ...(HOSTED_URL ? { signin: hostedSignIn(HOSTED_URL) } : {}),
}, HOSTED_URL)

function hostedSignIn(base: string) {
  return {
    start: (phone: string) => api.signinStart(base, phone),
    code: (loginId: string, code: string) => api.signinCode(base, loginId, code),
    password: (loginId: string, password: string) => api.signinPassword(base, loginId, password),
    keep: (saved: string | null) => void save(KEY_SIGNIN, saved),
    async done(token: string) {
      await save(KEY_TOKEN, token)
      store.set({ token, base, inbox: null, link: 'connecting', notice: 'Signed in. Pick the chats for your glasses.' })
      startLink()
    },
  }
}

function attachGlasses(b: EvenAppBridge): void {
  glasses = new Glasses(new ScreenManager(b, notice => store.set({ notice })), {
    send: msg => link?.send(msg) ?? false,
    sendAudio: pcm => (HOSTED_URL ? false : (link?.sendBinary(pcm) ?? false)),
    reconnect: () => link?.reconnect(),
    async mic(on) {
      // No microphone permission in the hosted build, and no dictation. The raw env literal (not HOSTED_URL)
      // lets the bundler drop the audioControl calls below, so the hosted bundle never contains them.
      if (import.meta.env.VITE_TAPBACK_HOSTED_URL) return false
      if (!on) return b.audioControl(false).catch(() => false)
      // Glasses mic first; the phone mic if the glasses can't (or in some hosts).
      for (const source of [AudioInputSource.Glasses, AudioInputSource.Phone]) {
        try {
          if (await b.audioControl(true, source)) {
            console.log('[tapback] mic on:', source)
            return true
          }
        } catch (err) {
          console.warn('[tapback] audioControl failed', source, err)
        }
      }
      return false
    },
  }, HOSTED_URL ? { dictation: false, intro: INTRO_TEXT_HOSTED } : {})
  const g = glasses
  g.render(store.get())
  store.subscribe(s => g.render(s))
}

async function loadSaved(): Promise<void> {
  const [token, base, signin] = await Promise.all([load(KEY_TOKEN), load(KEY_BACKEND), load(KEY_SIGNIN)])
  if (store.get().token) return // paired or signed in meanwhile: that is newer
  store.set({ token, base: HOSTED_URL ?? base ?? DEFAULT_BACKEND }) // the hosted build only ever talks to its server
  if (!token && HOSTED_URL) companion.restoreSignIn(signin)
}

const bridge = await connectBridge(onInput)
useBridgeStorage(bridge)
await loadSaved()
startLink() // first, so the glasses' first page already says "Connecting…"

if (bridge) {
  attachGlasses(bridge)
} else {
  store.set({ notice: 'No glasses connected: phone screen only.' })
  // A slow start (phone locked, WebView in the background) can bring the host after the first
  // wait: keep listening, and draw on the glasses as soon as it is there.
  void connectBridge(onInput, LATE_BRIDGE_MS).then(async late => {
    if (!late || glasses) return
    console.log('[tapback] Even host arrived late')
    useBridgeStorage(late)
    const { token } = store.get()
    if (token) await save(KEY_TOKEN, token) // saved to the page's storage only so far
    else await loadSaved() // the token may live only in the Even app's storage
    if (store.get().token && !link) startLink()
    attachGlasses(late)
    store.set({ notice: '' })
  })
}
// After Android suspends the WebView, the socket can be dead with the next retry far off.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') link?.wake()
})
window.addEventListener('online', () => link?.wake())
window.addEventListener('beforeunload', () => {
  glasses?.input({ kind: 'EXIT' }) // turns the mic off if a dictation is running
  link?.stop()
})
