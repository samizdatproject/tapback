/**
 * Build-time hosted mode. With VITE_TAPBACK_HOSTED_URL set (e.g. https://tapback.cls9.com) the
 * plugin talks only to that server: the phone screen signs in to Telegram instead of pairing,
 * and dictation is left out. Without it, this is the self-host build.
 */
export const HOSTED_URL: string | null = (import.meta.env.VITE_TAPBACK_HOSTED_URL ?? '').trim().replace(/\/+$/, '') || null
