import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RequestEvent } from 'nuxt/server'

vi.mock('nuxt/server', () => ({
  createError: ({ status, message }: { status: number, message: string }) => Object.assign(new Error(message), { status }),
  getRequestIP: (event: { ip: string }) => event.ip,
  useRuntimeConfig: () => ({ trustProxy: false })
}))

const { checkFailures, startAttempt } = await import('../server/utils/rate-limit')

const from = (ip: string) => ({ ip }) as unknown as RequestEvent
// Each test gets addresses of its own: the counts live in the module
let n = 0
let address = ''
beforeEach(() => {
  address = `owner${++n}@example.com`
})
afterEach(() => {
  vi.useRealTimers()
})

const fail = (ip: string, subject = address) => startAttempt(from(ip), [subject]).failed()
const locked = (ip: string, subject = address) => {
  try {
    checkFailures(from(ip), [subject])
    return false
  } catch (error) {
    return (error as { status?: number }).status === 429
  }
}

describe('sign-in failure limit', () => {
  it('locks an address for one IP after 10 wrong passwords', () => {
    for (let i = 0; i < 9; i++) fail('1.1.1.1')
    expect(locked('1.1.1.1')).toBe(false)
    fail('1.1.1.1')
    expect(locked('1.1.1.1')).toBe(true)
    expect(() => startAttempt(from('1.1.1.1'), [address])).toThrow()
  })

  it('leaves the owner on another IP alone', () => {
    for (let i = 0; i < 10; i++) fail('1.1.1.1')
    expect(locked('2.2.2.2')).toBe(false)
    startAttempt(from('2.2.2.2'), [address]).succeeded()
  })

  it('never counts sign-ins that worked or never reached a password check', () => {
    for (let i = 0; i < 20; i++) startAttempt(from('1.1.1.1'), [address]).succeeded()
    for (let i = 0; i < 20; i++) startAttempt(from('1.1.1.1'), [address]).release()
    expect(locked('1.1.1.1')).toBe(false)
  })

  it('starts this client over after it signs in', () => {
    for (let i = 0; i < 9; i++) fail('1.1.1.1')
    startAttempt(from('1.1.1.1'), [address]).succeeded()
    for (let i = 0; i < 9; i++) fail('1.1.1.1')
    expect(locked('1.1.1.1')).toBe(false)
  })

  it('holds a place for attempts still being checked, so a burst stops at the limit', () => {
    const inFlight = Array.from({ length: 10 }, () => startAttempt(from('1.1.1.1'), [address]))
    expect(() => startAttempt(from('1.1.1.1'), [address])).toThrow()
    // Settling twice gives back nothing extra
    inFlight[0]!.release()
    inFlight[0]!.release()
    const next = startAttempt(from('1.1.1.1'), [address])
    expect(() => startAttempt(from('1.1.1.1'), [address])).toThrow()
    for (const attempt of [...inFlight, next]) attempt.release()
    expect(locked('1.1.1.1')).toBe(false)
  })

  it('caps one address across all IPs at 100 wrong passwords', () => {
    for (let i = 0; i < 100; i++) fail(`10.0.${i >> 8}.${i & 255}`)
    expect(locked('9.9.9.9')).toBe(true)
    expect(locked('9.9.9.9', `other${n}@example.com`)).toBe(false)
  })

  it('counts the login name as well as the address', () => {
    const login = `login${n}`
    for (let i = 0; i < 10; i++) startAttempt(from('1.1.1.1'), [`alias${i}-${n}@example.com`, login]).failed()
    expect(locked('1.1.1.1', login)).toBe(true)
    expect(() => checkFailures(from('1.1.1.1'), [address, login])).toThrow()
  })

  it('lets go once the window has passed', () => {
    vi.useFakeTimers()
    for (let i = 0; i < 10; i++) fail('1.1.1.1')
    expect(locked('1.1.1.1')).toBe(true)
    vi.advanceTimersByTime(15 * 60_000 + 1)
    expect(locked('1.1.1.1')).toBe(false)
  })
})
