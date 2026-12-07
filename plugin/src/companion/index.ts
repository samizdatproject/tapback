import { HttpError, type Chat, type ChatKind } from '../net'
import type { State, Store } from '../state'
import { el, message } from './dom'
import { KEEP_SIGNIN_MS, keptStep, restoredStep, stepText, submitStep, type SignInApi, type SignInStep } from './signin'
import { triageSection, type TriageActions } from './triage'
import './style.css'

export interface CompanionActions extends TriageActions {
  pair(base: string, code: string): Promise<void>
  unpair(): Promise<void>
  /** Log the server out of Telegram and wipe its session. */
  logout(): Promise<void>
  loadChats(): Promise<Chat[]>
  savePicked(chatIds: string[]): Promise<void>
  /**
   * Hosted build only: Telegram sign-in, what to do with the device token it ends with, and where
   * to keep a sign-in in progress (`keptStep` output; null forgets it).
   */
  signin?: SignInApi & { done(token: string): Promise<void>; keep?(saved: string | null): void }
}

export interface Companion {
  /** Picks up a sign-in kept from before a WebView reload (the stored `keptStep` string). */
  restoreSignIn(saved: string | null): void
}

/** Phone-screen privacy summary. Hosted: the session lives on the TapBack server, not the user's own. */
export function privacyLines(hosted: string | null): string[] {
  const common = [
    'TapBack is an unofficial Telegram client. It uses the Telegram API.',
    'Only chats you pick reach the glasses, plus breakthrough chats if you turn that on. Opening a card marks it read.',
    'Reply suggestions come from fixed rules. No message is sent to any AI service.',
  ]
  if (hosted) {
    const host = new URL(hosted).host
    return [
      ...common,
      `Your Telegram session is stored encrypted on the TapBack server at ${host}, run by samizdatproject.`,
      'Message text is never stored. No AI reads your messages. Translation is done by Telegram itself.',
      'Sponsored messages in channels are shown as Telegram requires.',
      'Log out & delete my data ends the Telegram session and deletes everything TapBack kept for you.',
    ]
  }
  return [
    ...common,
    "Dictation audio goes only to your own server's speech-to-text.",
    'Sponsored messages in channels are shown as Telegram requires.',
    'Your server keeps no message text; the Telegram session is stored encrypted.',
  ]
}

const GROUPS: { kind: ChatKind; label: string }[] = [
  { kind: 'user', label: 'People' },
  { kind: 'group', label: 'Groups' },
  { kind: 'channel', label: 'Channels' },
]

const LINK_LABEL = { online: 'Online', connecting: 'Connecting…', offline: 'Offline · retrying' }

/**
 * The phone screen: pairing (hosted: Telegram sign-in), chat picker, status. Chat titles only
 * ever go in via textContent. `hosted` is the hosted server's URL, or null in the self-host build.
 */
export function mountCompanion(
  root: HTMLElement,
  store: Store,
  actions: CompanionActions,
  hosted: string | null = null,
): Companion {
  const status = el('p', { className: 'status', role: 'status' })
  const chip = el('span', { className: 'chip' })

  // Pair form
  const baseInput = el('input', {
    type: 'url',
    id: 'base',
    autocomplete: 'off',
    spellcheck: false,
    value: store.get().base,
  })
  const codeInput = el('input', {
    type: 'text',
    id: 'code',
    inputMode: 'numeric',
    autocomplete: 'one-time-code',
    maxLength: 6,
    pattern: '[0-9]{6}',
    placeholder: '123456',
  })
  const pairButton = el('button', { type: 'submit', className: 'primary' }, 'Pair')
  const pairForm = el(
    'form',
    { className: 'card' },
    el('h2', {}, 'Pair'),
    el('p', { className: 'hint' }, 'Start the TapBack backend, then type the 6-digit code it prints.'),
    el('label', { htmlFor: 'base' }, 'Backend URL'),
    baseInput,
    el('label', { htmlFor: 'code' }, 'Pairing code'),
    codeInput,
    pairButton,
  )

  // Sign-in form (hosted). The inputs are plain fields whose values only go to the server.
  let step: SignInStep = { step: 'phone' }
  let stepUntil = 0 // when the server forgets the sign-in in progress
  const phoneInput = el('input', { type: 'tel', id: 'phone', autocomplete: 'tel', placeholder: '+44 7700 900123' })
  const loginCodeInput = el('input', {
    type: 'text',
    id: 'login-code',
    inputMode: 'numeric',
    autocomplete: 'one-time-code',
    maxLength: 8,
  })
  const passwordInput = el('input', { type: 'password', id: 'password', autocomplete: 'current-password' })
  const fields = {
    phone: el('div', {}, el('label', { htmlFor: 'phone' }, 'Phone number'), phoneInput),
    code: el('div', {}, el('label', { htmlFor: 'login-code' }, 'Login code'), loginCodeInput),
    password: el('div', {}, el('label', { htmlFor: 'password' }, 'Two-step verification password'), passwordInput),
  }
  const signInHint = el('p', { className: 'hint' })
  const signInButton = el('button', { type: 'submit', className: 'primary' })
  const restartButton = el('button', { type: 'button' }, 'Start again')
  const signInForm = el(
    'form',
    { className: 'card' },
    el('h2', {}, 'Sign in with Telegram'),
    signInHint,
    fields.phone,
    fields.code,
    fields.password,
    el('div', { className: 'row start' }, signInButton, restartButton),
  )
  function showStep(next: SignInStep, keep = true): void {
    if (next.step === 'code' && (step.step !== 'code' || step.loginId !== next.loginId)) stepUntil = Date.now() + KEEP_SIGNIN_MS
    step = next
    if (keep) actions.signin?.keep?.(keptStep(step, stepUntil))
    const text = stepText(step)
    signInHint.textContent = text.hint
    signInButton.textContent = text.button
    fields.phone.hidden = step.step !== 'phone'
    fields.code.hidden = step.step !== 'code'
    fields.password.hidden = step.step !== 'password'
    restartButton.hidden = step.step === 'phone'
    loginCodeInput.value = ''
    passwordInput.value = ''
  }
  showStep(step, false)

  // Paired view
  const pairedWith = el('p', { className: 'hint' })
  const chatList = el('div', { className: 'chats' })
  const reloadButton = el('button', { type: 'button' }, 'Reload')
  const saveButton = el('button', { type: 'button', className: 'primary' }, 'Save')
  const unpairButton = el('button', { type: 'button', className: 'danger' }, 'Unpair')
  const LOGOUT_LABEL = hosted ? 'Log out & delete my data' : 'Log out & wipe'
  const logoutButton = el('button', { type: 'button', className: 'danger' }, LOGOUT_LABEL)
  const logoutHint = el('p', { className: 'hint', hidden: true })
  const pickCard = el(
    'section',
    { className: 'card' },
    el('h2', {}, 'Pick chats'),
    el('p', { className: 'hint' }, 'Only these chats show up on your glasses, unless you turn on breakthrough under Triage.'),
    chatList,
    el('div', { className: 'row' }, reloadButton, saveButton),
  )
  const deviceCard = el(
    'section',
    { className: 'card' },
    el('h2', {}, 'This device'),
    pairedWith,
    el('div', { className: 'row start' }, unpairButton, logoutButton),
    logoutHint,
  )
  const triage = triageSection(actions)
  const pairedView = el('div', { className: 'stack' }, pickCard, triage.element, deviceCard)
  const privacy = el(
    'section',
    { className: 'card' },
    el('h2', {}, 'Privacy'),
    el('ul', { className: 'privacy' }, ...privacyLines(hosted).map(line => el('li', {}, line))),
  )
  if (hosted) {
    // Plain text, not links: in the Even app a link may do nothing or replace TapBack's own page.
    const host = new URL(hosted).host
    privacy.append(
      el('p', { className: 'hint' }, 'Privacy policy: ', el('span', { className: 'url' }, `${host}/privacy`)),
      el('p', { className: 'hint' }, 'Terms of use: ', el('span', { className: 'url' }, `${host}/terms`)),
      el('p', { className: 'hint' }, 'Questions or deletion requests: ', el('span', { className: 'url' }, 'samizdatproject@proton.me')),
    )
    unpairButton.hidden = true // the account lives on the server; logging out is how to leave
  }

  root.replaceChildren(
    el(
      'main',
      { className: 'panel' },
      el(
        'header',
        {},
        el('div', {}, el('h1', {}, 'TapBack'), el('p', { className: 'tagline' }, 'Only the chats you pick, one card at a time.')),
        chip,
      ),
      el('p', { className: 'legal' }, 'Unofficial Telegram client · uses the Telegram API'),
      status,
      pairForm,
      signInForm,
      pairedView,
      privacy,
    ),
  )

  const say = (text: string) => store.set({ notice: text })

  async function busy(button: HTMLButtonElement, work: () => Promise<void>): Promise<void> {
    button.disabled = true
    try {
      await work()
    } catch (err) {
      say(message(err))
    } finally {
      button.disabled = false
    }
  }

  function renderChats(chats: Chat[]): void {
    chatList.replaceChildren()
    if (chats.length === 0) {
      chatList.append(el('p', { className: 'hint' }, 'No chats found on this Telegram account.'))
      return
    }
    for (const group of GROUPS) {
      const items = chats.filter(c => c.kind === group.kind)
      if (items.length === 0) continue
      const list = el('ul')
      for (const chat of items) {
        const box = el('input', { type: 'checkbox', checked: chat.picked, value: chat.id })
        const title = el('span', { className: 'title', textContent: chat.title || 'Untitled chat' })
        const label = el('label', {}, box, title)
        if (chat.unread > 0) label.append(el('span', { className: 'badge', textContent: String(chat.unread) }))
        list.append(el('li', {}, label))
      }
      chatList.append(el('h3', {}, group.label), list)
    }
  }

  let chats: 'idle' | 'loading' | 'loaded' | 'failed' = 'idle'
  async function loadChats(): Promise<void> {
    chats = 'loading'
    chatList.replaceChildren(el('p', { className: 'hint' }, 'Loading chats…'))
    try {
      renderChats(await actions.loadChats())
      chats = 'loaded'
    } catch (err) {
      chats = 'failed'
      chatList.replaceChildren(el('p', { className: 'hint' }, "Couldn't load chats. Reload when the server is back."))
      throw err
    }
  }

  pairForm.addEventListener('submit', ev => {
    ev.preventDefault()
    const code = codeInput.value.trim()
    if (!/^\d{6}$/.test(code)) {
      say('The pairing code is 6 digits.')
      return
    }
    void busy(pairButton, async () => {
      say('Pairing…')
      try {
        await actions.pair(baseInput.value, code)
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) throw new Error('Wrong or expired code. Get a new one from the backend.')
        throw err
      }
      codeInput.value = ''
    })
  })

  signInForm.addEventListener('submit', ev => {
    ev.preventDefault()
    const signin = actions.signin
    if (!signin) return
    const input = step.step === 'phone' ? phoneInput : step.step === 'code' ? loginCodeInput : passwordInput
    void busy(signInButton, async () => {
      say(step.step === 'phone' ? 'Asking Telegram for a code…' : 'Signing in…')
      const out = await submitStep(step, input.value, signin)
      if (out.token) {
        phoneInput.value = ''
        showStep({ step: 'phone' })
        await signin.done(out.token)
        return
      }
      if (out.next !== step) showStep(out.next)
      say(out.error ?? (out.next.step === 'password' ? 'Two-step verification is on.' : 'Code sent.'))
    })
  })
  restartButton.addEventListener('click', () => {
    showStep({ step: 'phone' })
    say('')
  })

  reloadButton.addEventListener('click', () => void busy(reloadButton, loadChats))

  saveButton.addEventListener('click', () =>
    void busy(saveButton, async () => {
      const ids = Array.from(chatList.querySelectorAll<HTMLInputElement>('input[type=checkbox]:checked'), b => b.value)
      await actions.savePicked(ids)
      say(`Saved. ${ids.length} chat${ids.length === 1 ? '' : 's'} on your glasses.`)
    }),
  )

  unpairButton.addEventListener('click', () => void busy(unpairButton, actions.unpair))

  // Destructive: the first tap only arms it for 5 s.
  let armed: ReturnType<typeof setTimeout> | null = null
  const disarm = () => {
    if (armed) clearTimeout(armed)
    armed = null
    logoutHint.hidden = true
    logoutButton.textContent = LOGOUT_LABEL
  }
  logoutButton.addEventListener('click', () => {
    if (!armed) {
      logoutHint.textContent = hosted
        ? 'This signs TapBack out of Telegram and deletes your session, picks and settings from the server. Tap again to confirm'
        : 'This signs TapBack out of Telegram on the server and deletes the session. Tap again to confirm'
      logoutHint.hidden = false
      logoutButton.textContent = 'Tap again to confirm'
      armed = setTimeout(disarm, 5000)
      return
    }
    disarm()
    void busy(logoutButton, async () => {
      say('Logging out…')
      await actions.logout()
    })
  })

  let wasPaired: boolean | null = null
  let wasOnline: boolean | null = null
  let shownBase = ''
  function render(state: State): void {
    const paired = state.token !== null
    pairForm.hidden = paired || hosted !== null
    signInForm.hidden = paired || hosted === null
    pairedView.hidden = !paired
    chip.hidden = !paired
    chip.textContent = LINK_LABEL[state.link]
    chip.className = `chip chip-${state.link}`
    status.textContent = state.notice
    pairedWith.textContent = hosted ? `Signed in to Telegram through ${new URL(hosted).host}` : `Paired with ${state.base}`
    if (state.base !== shownBase) baseInput.value = shownBase = state.base
    // Load on pairing, and again once the server is back if that failed.
    const retry = state.link === 'online' && wasOnline === false && chats === 'failed'
    if (paired && (wasPaired !== true || retry)) {
      void loadChats().catch(err => say(message(err)))
      void triage.load().catch(() => {}) // the section shows its own error
    }
    wasPaired = paired
    wasOnline = state.link === 'online'
  }

  store.subscribe(render)
  render(store.get())

  return {
    restoreSignIn(saved) {
      const kept = restoredStep(saved, Date.now())
      if (!kept || !actions.signin || store.get().token || step.step !== 'phone') return // never over a sign-in in progress
      step = kept.step // keeps stepUntil from the first phone step, as the server does
      stepUntil = kept.until
      showStep(kept.step, false)
      say('Finish signing in where you left off.')
    },
  }
}
