/**
 * What the app has already fetched, kept in this browser (IndexedDB) so a
 * reload shows it at once while the server is asked again: folders,
 * calendars and their events, contacts and the messages read lately.
 *
 * Entries belong to one mailbox and one kind, and each kind keeps only its
 * newest few (see LIMITS). Signing out of a mailbox forgets its entries,
 * and nothing is kept longer than a session lasts.
 * Every call fails quietly: storage can be off (a private window, blocked
 * site data) and the app then simply works from the server as before
 */

/** Bump to drop every entry when what is stored changes shape */
const VERSION = 1
const DB = 'citrusmail-cache'
const STORE = 'entries'

export type CacheKind = 'folders' | 'calendars' | 'events' | 'contacts' | 'books' | 'message'

/** How many entries of each kind a mailbox keeps, newest first */
const LIMITS: Record<CacheKind, number> = {
  folders: 1,
  calendars: 1,
  // A range per week, month chunk or year view visited
  events: 60,
  contacts: 1,
  books: 1,
  message: 300
}

/**
 * How long anything is kept: as long as a session (nuxt.config.ts), so mail
 * from a browser left signed out doesn't stay readable in it for good
 */
export const CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000

/** Saved before CACHE_MAX_AGE ago, or at an unknown time: too old to show */
export const isCacheFresh = (at: unknown, now = Date.now()) => typeof at === 'number' && now - at < CACHE_MAX_AGE

/** Bigger entries (in characters) aren't kept: fetched again when needed */
const MAX_ENTRY = 2_000_000

interface Entry<T = unknown> {
  id: string
  account: string
  kind: CacheKind
  at: number
  data: T
}

let opening: Promise<IDBDatabase | undefined> | undefined

function database(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(undefined)
  opening ??= new Promise<IDBDatabase | undefined>((resolve) => {
    try {
      const request = indexedDB.open(DB, VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE)
        const store = db.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex('account', 'account')
        store.createIndex('kind', ['account', 'kind'])
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(undefined)
      request.onblocked = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
  return opening
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** How a message is kept: by its folder and id, since an id only means something in its folder */
export const messageCacheKey = (folder: string, id: string) => `${folder}\0${id}`

const idOf = (account: string, kind: CacheKind, key: string) => `${account.toLowerCase()}\0${kind}\0${key}`

/** The copy kept of one thing, if there is one */
export async function readCache<T>(account: string | undefined, kind: CacheKind, key = ''): Promise<T | undefined> {
  if (!account) return undefined
  try {
    const db = await database()
    if (!db) return undefined
    const id = idOf(account, kind, key)
    const entry = await done(db.transaction(STORE).objectStore(STORE).get(id)) as Entry<T> | undefined
    if (entry && !isCacheFresh(entry.at)) {
      await done(db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id))
      return undefined
    }
    return entry?.data
  } catch {
    return undefined
  }
}

const pruning = new Set<string>()

/** Keeps a copy, then drops the oldest of its kind past the limit */
export async function writeCache(account: string | undefined, kind: CacheKind, key: string, data: unknown): Promise<void> {
  if (!account) return
  try {
    const db = await database()
    if (!db) return
    // A reactive proxy can't be cloned into IndexedDB: store plain data
    const json = JSON.stringify(data)
    // One huge newsletter shouldn't take the room of a hundred messages
    if (json.length > MAX_ENTRY) return
    const plain = JSON.parse(json) as unknown
    const entry: Entry = { id: idOf(account, kind, key), account: account.toLowerCase(), kind, at: Date.now(), data: plain }
    await done(db.transaction(STORE, 'readwrite').objectStore(STORE).put(entry))
    prune(db, account.toLowerCase(), kind)
  } catch {
    // Full or unavailable: the app still works from the server
  }
}

/** Drops the oldest entries of a kind past its limit, once at a time per kind */
async function prune(db: IDBDatabase, account: string, kind: CacheKind) {
  const tag = `${account}\0${kind}`
  if (pruning.has(tag)) return
  pruning.add(tag)
  try {
    const store = db.transaction(STORE).objectStore(STORE)
    const entries = await done(store.index('kind').getAll([account, kind])) as Entry[]
    const extra = entries.sort((a, b) => b.at - a.at).slice(LIMITS[kind])
    if (!extra.length) return
    const writable = db.transaction(STORE, 'readwrite').objectStore(STORE)
    await Promise.all(extra.map(entry => done(writable.delete(entry.id))))
  } catch {
    // Pruning again next write is fine
  } finally {
    pruning.delete(tag)
  }
}

/** Forgets one thing, e.g. a message that was deleted */
export async function dropCache(account: string | undefined, kind: CacheKind, key = ''): Promise<void> {
  if (!account) return
  try {
    const db = await database()
    if (db) await done(db.transaction(STORE, 'readwrite').objectStore(STORE).delete(idOf(account, kind, key)))
  } catch {
    // Nothing to forget
  }
}

/** Forgets everything kept for a mailbox: on signing out of it */
export async function forgetAccount(account: string): Promise<void> {
  forgetLists([account])
  try {
    const db = await database()
    if (!db) return
    const keys = await done(db.transaction(STORE).objectStore(STORE).index('account').getAllKeys(account.toLowerCase()))
    const store = db.transaction(STORE, 'readwrite').objectStore(STORE)
    await Promise.all(keys.map(key => done(store.delete(key))))
  } catch {
    // Nothing to forget
  }
}

/** Forgets everything kept in this browser: on signing out of every mailbox */
export async function forgetAll(): Promise<void> {
  saveLists(null)
  try {
    const db = await database()
    if (db) await done(db.transaction(STORE, 'readwrite').objectStore(STORE).clear())
  } catch {
    // Nothing to forget
  }
}

/* Message lists ------------------------------------------------------ */
// The last page seen of each folder (useMail) lives in localStorage, keyed
// by a JSON array that starts with the mailbox's address

export const LIST_CACHE = 'citrusmail-list-cache'

/** The saved pages, without those of the given mailboxes and those too old to show */
export function pruneLists<T>(lists: Record<string, T>, emails: string[], now = Date.now()): Record<string, T> {
  const dropped = new Set(emails.map(email => email.toLowerCase()))
  return Object.fromEntries(Object.entries(lists).filter(([key, value]) => {
    const email = String(readKey(key)[0] ?? '').toLowerCase()
    return !dropped.has(email) && isCacheFresh((value as { at?: unknown } | undefined)?.at, now)
  }))
}

/** Forgets the saved pages of these mailboxes (and any too old to show) */
export function forgetLists(emails: string[]) {
  let lists: Record<string, unknown>
  try {
    lists = JSON.parse(localStorage.getItem(LIST_CACHE) ?? '{}') as Record<string, unknown>
  } catch {
    lists = {}
  }
  const kept = pruneLists(lists ?? {}, emails)
  if (Object.keys(kept).length !== Object.keys(lists ?? {}).length) saveLists(kept)
}

/**
 * Writes the saved pages, or removes them all (null). useMail holds them in
 * a useLocalStorage ref that would write its copy back with the next page
 * it saves: the same 'storage' event useLocalStorage sends brings it up to date
 */
function saveLists(lists: Record<string, unknown> | null) {
  try {
    const before = localStorage.getItem(LIST_CACHE)
    const after = lists ? JSON.stringify(lists) : null
    if (after === null) localStorage.removeItem(LIST_CACHE)
    else localStorage.setItem(LIST_CACHE, after)
    window.dispatchEvent(new StorageEvent('storage', { key: LIST_CACHE, oldValue: before, newValue: after, storageArea: localStorage }))
  } catch {
    // Storage off
  }
}

function readKey(key: string): unknown[] {
  try {
    const value = JSON.parse(key)
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}
