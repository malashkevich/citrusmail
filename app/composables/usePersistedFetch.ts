import type { AsyncDataRequestStatus } from '#app'
import type { CacheKind } from '~/utils/offline-store'

/**
 * Shows the copy kept in this browser while a `useFetch` asks the server,
 * then keeps what the server answered for next time. The server's answer
 * always wins: the kept copy only fills the wait, or stands in when the
 * server can't be reached.
 *
 *   const { data, status, error } = useFetch('/api/folders', ...)
 *   usePersistedFetch('folders', () => '', data, status)
 */
export function usePersistedFetch<T>(
  kind: CacheKind,
  key: () => string,
  data: Ref<T>,
  status: Ref<AsyncDataRequestStatus>
) {
  const { account } = useShell()
  const email = () => account.value?.email

  async function restore() {
    const wanted = key()
    const kept = await readCache<T>(email(), kind, wanted)
    // Only while the server hasn't answered for this same key
    if (kept === undefined || key() !== wanted || status.value === 'success') return
    data.value = kept
  }

  watch([key, email], () => {
    if (status.value === 'pending' || status.value === 'idle') restore()
  }, { immediate: true })

  // Offline or a server error: the kept copy is better than nothing
  watch(status, (now) => {
    if (now === 'error') restore()
  })

  // What the server answered, and changes made here after it (a contact
  // saved, a folder's unread count), kept for next time
  watchDebounced([data, status], () => {
    if (status.value === 'success') writeCache(email(), kind, key(), data.value)
  }, { debounce: 500, deep: true })
}
