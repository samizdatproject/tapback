import { HttpError, type SignInResult } from '../net'

// Hosted sign-in on the phone screen: phone -> code -> (two-step verification password).
// Pure, so it can be tested. Nothing typed here is ever logged; it only goes to the server.

export type SignInStep = { step: 'phone' } | { step: 'code'; loginId: string } | { step: 'password'; loginId: string }

export interface SignInApi {
  start(phone: string): Promise<{ loginId: string }>
  code(loginId: string, code: string): Promise<SignInResult>
  password(loginId: string, password: string): Promise<SignInResult>
}

export interface SignInOutcome {
  next: SignInStep
  /** Set once Telegram accepted the sign-in. */
  token: string | null
  error: string | null
}

/** "+44 (7700) 900-123" → "+447700900123", as the server reads it. */
export function cleanPhone(raw: string): string {
  return raw.replace(/[\s().-]/g, '')
}

export function phoneError(phone: string): string | null {
  return /^\+?\d{7,15}$/.test(phone) ? null : 'Type your phone number in international format, for example +44 7700 900123.'
}

export function cleanCode(raw: string): string {
  return raw.replace(/[\s-]/g, '')
}

export function codeError(code: string): string | null {
  return /^\d{4,8}$/.test(code) ? null : 'The code is the digits Telegram sent you.'
}

/** What the form shows for each step. */
export function stepText(step: SignInStep): { hint: string; button: string } {
  switch (step.step) {
    case 'phone':
      return { hint: 'Telegram sends a login code to your Telegram app.', button: 'Send code' }
    case 'code':
      return { hint: 'Type the code Telegram just sent you, usually as a message in the Telegram app.', button: 'Sign in' }
    case 'password':
      return { hint: 'Your account has two-step verification. Type your Telegram password.', button: 'Sign in' }
  }
}

/** Runs one step. A login the server ended (expired, too many tries, refused) starts over at the phone number. */
export async function submitStep(step: SignInStep, value: string, api: SignInApi): Promise<SignInOutcome> {
  const stay = (error: string): SignInOutcome => ({ next: step, token: null, error })
  try {
    if (step.step === 'phone') {
      const phone = cleanPhone(value)
      const bad = phoneError(phone)
      if (bad) return stay(bad)
      const { loginId } = await api.start(phone)
      if (!loginId) return stay('The server sent no login id. Try again.')
      return { next: { step: 'code', loginId }, token: null, error: null }
    }
    let result: SignInResult
    if (step.step === 'code') {
      const code = cleanCode(value)
      const bad = codeError(code)
      if (bad) return stay(bad)
      result = await api.code(step.loginId, code)
    } else {
      if (!value) return stay('Type your two-step verification password.')
      result = await api.password(step.loginId, value)
    }
    if ('needPassword' in result && result.needPassword) {
      return { next: { step: 'password', loginId: step.loginId }, token: null, error: null }
    }
    if ('token' in result && result.token) return { next: step, token: result.token, error: null }
    return stay('The server sent no token. Try again.')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // After the phone step, these end the login on the server: 410 expired or used up, 429 too many
    // wrong tries, 403 refused (server full). Each needs a new code.
    const ended = err instanceof HttpError && [403, 410, 429].includes(err.status)
    if (step.step !== 'phone' && ended) {
      return { next: { step: 'phone' }, token: null, error: message }
    }
    return stay(message)
  }
}

// A sign-in waiting for its code or password survives a WebView reload: reading the code means
// switching to the Telegram app, and the phone may drop TapBack's page meanwhile. Only the login
// id and the step are kept, never the phone number, the code or the password, and only for as
// long as the server keeps the sign-in (5 minutes from the phone step).
export const KEEP_SIGNIN_MS = 280_000

/** What to store for `step`, or null to forget it (back at the phone number). */
export function keptStep(step: SignInStep, until: number): string | null {
  return step.step === 'phone' ? null : JSON.stringify({ step: step.step, loginId: step.loginId, until })
}

/** The stored sign-in, if it is still valid at `now`. */
export function restoredStep(raw: string | null, now: number): { step: SignInStep; until: number } | null {
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null) return null
    const { step, loginId, until } = v as Record<string, unknown>
    if ((step !== 'code' && step !== 'password') || typeof loginId !== 'string' || !loginId) return null
    if (typeof until !== 'number' || until <= now || until > now + KEEP_SIGNIN_MS) return null
    return { step: { step, loginId }, until }
  } catch {
    return null
  }
}
