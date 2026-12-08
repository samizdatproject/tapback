import { describe, expect, it, vi } from 'vitest'
import { HttpError, type SignInResult } from '../net'
import { privacyLines } from './index'
import {
  KEEP_SIGNIN_MS,
  cleanCode,
  cleanPhone,
  codeError,
  keptStep,
  phoneError,
  restoredStep,
  stepText,
  submitStep,
  type SignInApi,
} from './signin'

function fakeApi(over: Partial<SignInApi> = {}) {
  const calls: string[][] = []
  const api: SignInApi = {
    start: vi.fn(async (phone: string) => (calls.push(['start', phone]), { loginId: 'L1' })),
    code: vi.fn(async (loginId: string, code: string): Promise<SignInResult> => (calls.push(['code', loginId, code]), { token: 'T' })),
    password: vi.fn(async (loginId: string, pw: string): Promise<SignInResult> => (calls.push(['password', loginId, pw]), { token: 'T2' })),
    ...over,
  }
  return { api, calls }
}

describe('sign-in form logic', () => {
  it('cleans and checks the phone number and code like the server', () => {
    expect(cleanPhone(' +44 (7700) 900-123 ')).toBe('+447700900123')
    expect(phoneError('+447700900123')).toBeNull()
    expect(phoneError('call me')).toContain('international format')
    expect(phoneError('+12')).not.toBeNull()
    expect(cleanCode(' 24 680 ')).toBe('24680')
    expect(codeError('24680')).toBeNull()
    expect(codeError('abc')).toBe('The code is the digits Telegram sent you.')
  })

  it('phone → code → token', async () => {
    const { api, calls } = fakeApi()
    const first = await submitStep({ step: 'phone' }, '+44 7700 900123', api)
    expect(first).toEqual({ next: { step: 'code', loginId: 'L1' }, token: null, error: null })
    const second = await submitStep(first.next, '24680', api)
    expect(second.token).toBe('T')
    expect(calls).toEqual([['start', '+447700900123'], ['code', 'L1', '24680']])
  })

  it('asks for the two-step verification password when Telegram wants it', async () => {
    const { api, calls } = fakeApi({ code: async () => ({ needPassword: true }) })
    const out = await submitStep({ step: 'code', loginId: 'L1' }, '24680', api)
    expect(out).toEqual({ next: { step: 'password', loginId: 'L1' }, token: null, error: null })
    expect(stepText(out.next).hint).toContain('two-step verification')
    const done = await submitStep(out.next, ' spaces kept ', api)
    expect(done.token).toBe('T2')
    expect(calls.at(-1)).toEqual(['password', 'L1', ' spaces kept ']) // a password is sent as typed
  })

  it('never calls the server with a value that is obviously wrong', async () => {
    const { api } = fakeApi()
    expect((await submitStep({ step: 'phone' }, 'hello', api)).error).toContain('international format')
    expect((await submitStep({ step: 'code', loginId: 'L1' }, '12', api)).error).toContain('digits')
    expect((await submitStep({ step: 'password', loginId: 'L1' }, '', api)).error).toContain('password')
    expect(api.start).not.toHaveBeenCalled()
    expect(api.code).not.toHaveBeenCalled()
    expect(api.password).not.toHaveBeenCalled()
  })

  it('a wrong code stays on the code step with the server message', async () => {
    const { api } = fakeApi({ code: async () => Promise.reject(new HttpError(400, 'Wrong code. Check the code Telegram sent you and try again.')) })
    const step = { step: 'code' as const, loginId: 'L1' }
    const out = await submitStep(step, '11111', api)
    expect(out.next).toBe(step)
    expect(out.error).toContain('Wrong code')
  })

  it('an expired, used-up or refused login starts again at the phone number', async () => {
    for (const status of [410, 429, 403]) {
      const { api } = fakeApi({ code: async () => Promise.reject(new HttpError(status, 'This sign-in expired. Start again.')) })
      const out = await submitStep({ step: 'code', loginId: 'L1' }, '24680', api)
      expect(out.next).toEqual({ step: 'phone' })
      expect(out.token).toBeNull()
    }
  })

  it('a rate limit on the phone step keeps the number typed in', async () => {
    const { api } = fakeApi({ start: async () => Promise.reject(new HttpError(429, 'Too many sign-in attempts from your network. Try again in an hour.')) })
    const out = await submitStep({ step: 'phone' }, '+447700900123', api)
    expect(out.next).toEqual({ step: 'phone' })
    expect(out.error).toContain('hour')
  })

  it('never logs what was typed', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}))
    const { api } = fakeApi({ code: async () => ({ needPassword: true }) })
    await submitStep({ step: 'phone' }, '+447700900123', api)
    await submitStep({ step: 'code', loginId: 'L1' }, '24680', api)
    await submitStep({ step: 'password', loginId: 'L1' }, 'hunter2', api)
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
  })
})

describe('phone-screen privacy text', () => {
  it('hosted: says where the session is kept, by whom, and that no AI reads messages', () => {
    const lines = privacyLines('https://tapback.cls9.com').join('\n')
    expect(lines).toContain('stored encrypted on the TapBack server at tapback.cls9.com, run by samizdatproject')
    expect(lines).toContain('Message text is never stored')
    expect(lines).toContain('No AI reads your messages')
    expect(lines).toContain('Translation is done by Telegram itself')
    expect(lines).not.toContain('Dictation')
  })

  it('self-host keeps the original text', () => {
    expect(privacyLines(null)).toContain("Dictation audio goes only to your own server's speech-to-text.")
  })
})

describe('a sign-in kept across a WebView reload', () => {
  it('keeps only the step and login id, and forgets it at the phone step', () => {
    const saved = keptStep({ step: 'code', loginId: 'L1' }, 1000 + KEEP_SIGNIN_MS)
    expect(JSON.parse(saved!)).toEqual({ step: 'code', loginId: 'L1', until: 1000 + KEEP_SIGNIN_MS })
    expect(keptStep({ step: 'phone' }, 5)).toBeNull()
  })

  it('restores it only while the server still has it', () => {
    const saved = keptStep({ step: 'password', loginId: 'L2' }, 1000 + KEEP_SIGNIN_MS)
    expect(restoredStep(saved, 2000)).toEqual({ step: { step: 'password', loginId: 'L2' }, until: 1000 + KEEP_SIGNIN_MS })
    expect(restoredStep(saved, 1000 + KEEP_SIGNIN_MS)).toBeNull()
  })

  it('ignores anything malformed or from the future', () => {
    for (const raw of [null, '', 'nope', '[]', '{"step":"phone","loginId":"L","until":9}', '{"step":"code","loginId":"","until":9}'])
      expect(restoredStep(raw, 1)).toBeNull()
    expect(restoredStep(JSON.stringify({ step: 'code', loginId: 'L', until: 10 * KEEP_SIGNIN_MS }), 0)).toBeNull()
  })
})
