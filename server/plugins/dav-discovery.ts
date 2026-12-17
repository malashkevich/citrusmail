// A mailbox whose calendar and contacts weren't found when it signed in (the
// server may keep them on the mail host, where CitrusMail didn't look before)
// gets them filled in the next time the app loads its session, so Calendar,
// Contacts and Settings all see them without signing in again.
// A mailbox signed in before sign-in recorded whose data it is (`identity`,
// see store.ts) gets that filled in the same way. Both in one hook, so one
// save can't undo the other
export default defineNitroPlugin(() => {
  sessionHooks.hook('fetch', async (session, event) => {
    const accounts = [session.secure?.account, ...(session.secure?.others ?? [])].filter((item): item is AccountSettings => !!item)
    // An address that was emptied in Settings ('') means that service is off
    const missing = (item: AccountSettings) => item.caldav === undefined || item.carddav === undefined
    if (!accounts.some(item => missing(item) || item.identity === undefined)) return

    let changed = false
    const filled = await Promise.all(accounts.map(async (item) => {
      let next = item
      if (missing(item)) {
        const found = await foundOnMailHost(item)
        next = { ...next, caldav: item.caldav ?? found.caldav, carddav: item.carddav ?? found.carddav }
        if (next.caldav !== item.caldav || next.carddav !== item.carddav) changed = true
      }
      if (item.identity === undefined) {
        const identity = await identityFor(item).catch(() => undefined)
        if (identity !== undefined) {
          next = { ...next, identity }
          changed = true
        }
      }
      return next
    }))
    if (changed) session.user = await saveSessionAccounts(event, filled)
  })
})
