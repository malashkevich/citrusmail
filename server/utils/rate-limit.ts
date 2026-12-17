import type { RequestEvent } from 'nuxt/server'
import { createError, getRequestIP, useRuntimeConfig } from 'nuxt/server'

const hits = new Map<string, { count: number, reset: number }>()

/** Behind a reverse proxy NUXT_TRUST_PROXY=true gives each visitor their own bucket */
function clientIp(event: RequestEvent) {
  const trustProxy = String(useRuntimeConfig().trustProxy) === 'true'
  return getRequestIP(event, { xForwardedFor: trustProxy }) ?? 'unknown'
}

/**
 * A fixed-window, per-instance limit keyed by client IP (or by `subject`, such
 * as an email address). Cheap on purpose: it only has to stop one client
 * hammering discovery or password guessing. Behind a reverse proxy set
 * NUXT_TRUST_PROXY=true so each visitor gets their own bucket.
 */
export function rateLimit(event: RequestEvent, bucket: string, limit: number, windowMs = 60_000, subject?: string) {
  const now = Date.now()
  const key = `${bucket}:${subject ?? clientIp(event)}`
  const entry = hits.get(key)
  if (!entry || entry.reset < now) {
    hits.set(key, { count: 1, reset: now + windowMs })
    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (v.reset < now) hits.delete(k)
    }
    return
  }
  if (++entry.count > limit) {
    throw createError({ status: 429, message: 'Too many attempts. Please wait a minute and try again.' })
  }
}

interface FailureRule {
  bucket: string
  limit: number
  windowMs: number
  /** Count per address and IP together, rather than per address alone */
  perIp: boolean
}

/**
 * Sign-in failures, per address. Only a refused password counts, so nobody can
 * lock a mailbox's owner out just by asking to sign in as them.
 *
 * Per address and IP is the real limit: one client gets 10 wrong passwords a
 * quarter hour, and the owner signing in from elsewhere isn't affected.
 * Per address alone is a backstop against guessing spread over many IPs. The
 * trade-off: an attacker with enough IPs can still lock the address for
 * everyone, but it takes 100 wrong passwords an hour rather than 10 requests,
 * and the per-IP 'login' limit slows that down too.
 */
const LOGIN_FAILURE_RULES: FailureRule[] = [
  { bucket: 'login-failed', limit: 10, windowMs: 15 * 60_000, perIp: true },
  { bucket: 'login-failed-any-ip', limit: 100, windowMs: 60 * 60_000, perIp: false }
]

/** `pending` is sign-ins still being checked, so a burst can't all get in before the first one fails */
const failures = new Map<string, { count: number, pending: number, reset: number }>()

function failureKeys(event: RequestEvent, subjects: string[], rules: FailureRule[]) {
  const ip = rules.some(rule => rule.perIp) ? clientIp(event) : ''
  return rules.flatMap(rule => [...new Set(subjects)].map(subject => ({
    rule,
    key: rule.perIp ? `${rule.bucket}:${subject}:${ip}` : `${rule.bucket}:${subject}`
  })))
}

/** The entry for a key, its count cleared once its window has passed */
function failureEntry(key: string, windowMs: number, now: number) {
  let entry = failures.get(key)
  if (!entry) {
    entry = { count: 0, pending: 0, reset: now + windowMs }
    failures.set(key, entry)
  } else if (entry.reset < now) {
    entry.count = 0
    entry.reset = now + windowMs
  }
  return entry
}

function forget(key: string) {
  const entry = failures.get(key)
  if (entry && !entry.pending && !entry.count) failures.delete(key)
}

/** Throws 429 when any of the addresses has had too many failed sign-ins */
export function checkFailures(event: RequestEvent, subjects: string[], rules = LOGIN_FAILURE_RULES) {
  const now = Date.now()
  for (const { rule, key } of failureKeys(event, subjects, rules)) {
    const entry = failures.get(key)
    if (!entry) continue
    const count = entry.reset < now ? 0 : entry.count
    if (count + entry.pending >= rule.limit) {
      throw createError({ status: 429, message: 'Too many failed sign-in attempts. Please wait a few minutes and try again.' })
    }
  }
}

export interface FailureAttempt {
  /** The password was refused: counts towards the limit */
  failed(): void
  /** Signed in: this client's count for the address starts over */
  succeeded(): void
  /** Neither (the server was down, say): nothing counts */
  release(): void
}

/**
 * Checks the limit and holds a place for this attempt until it's settled.
 * Settle it exactly once, whatever happens, or the place stays held
 */
export function startAttempt(event: RequestEvent, subjects: string[], rules = LOGIN_FAILURE_RULES): FailureAttempt {
  checkFailures(event, subjects, rules)
  const now = Date.now()
  const keys = failureKeys(event, subjects, rules)
  for (const { rule, key } of keys) failureEntry(key, rule.windowMs, now).pending++
  if (failures.size > 10_000) {
    for (const [k, v] of failures) if (!v.pending && v.reset < now) failures.delete(k)
  }

  let settled = false
  const settle = (outcome: 'failed' | 'succeeded' | 'released') => {
    if (settled) return
    settled = true
    const now = Date.now()
    for (const { rule, key } of keys) {
      const entry = failureEntry(key, rule.windowMs, now)
      entry.pending = Math.max(0, entry.pending - 1)
      if (outcome === 'failed') entry.count++
      // The address-wide count stays: it's a budget of guesses, which the owner signing in shouldn't refill
      else if (outcome === 'succeeded' && rule.perIp) entry.count = 0
      forget(key)
    }
  }
  return {
    failed: () => settle('failed'),
    succeeded: () => settle('succeeded'),
    release: () => settle('released')
  }
}
