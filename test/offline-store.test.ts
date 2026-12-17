import { describe, expect, it } from 'vitest'
import { CACHE_MAX_AGE, isCacheFresh, pruneLists } from '../app/utils/offline-store'

const now = Date.UTC(2026, 11, 17)
const key = (email: string, folder = 'INBOX') => JSON.stringify([email, { folder }, ''])

// Mail kept in the browser goes with the mailbox, and never outlives a session
describe('saved message lists', () => {
  const lists = {
    [key('Me@Example.com')]: { at: now - 1000 },
    [key('me@example.com', 'Sent')]: { at: now - 1000 },
    [key('other@example.com')]: { at: now - 1000 },
    [key('other@example.com', 'Old')]: { at: now - CACHE_MAX_AGE - 1 },
    'not json': { at: now }
  }

  it('drops a mailbox\'s pages whatever the case of its address', () => {
    expect(Object.keys(pruneLists(lists, ['ME@example.com'], now))).toEqual([key('other@example.com'), 'not json'])
  })

  it('drops pages older than a session lasts', () => {
    expect(Object.keys(pruneLists(lists, [], now))).not.toContain(key('other@example.com', 'Old'))
  })

  it('treats an entry with no time as too old', () => {
    expect(isCacheFresh(undefined, now)).toBe(false)
    expect(isCacheFresh(now - CACHE_MAX_AGE + 1, now)).toBe(true)
    expect(isCacheFresh(now - CACHE_MAX_AGE, now)).toBe(false)
  })
})
