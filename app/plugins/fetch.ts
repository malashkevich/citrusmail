// Every API call carries the viewer's timezone (the calendar converts server
// times into it) and a lapsed session sends the viewer back to sign in
export default defineNuxtPlugin(() => {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  // Taken here, while the app's context is there: the error hook runs outside it
  const { clear } = useUserSession()

  globalThis.$fetch = $fetch.create({
    onRequest({ options }) {
      options.headers = new Headers(options.headers)
      options.headers.set('x-timezone', timezone)
    },
    async onResponseError({ request, response }) {
      const url = typeof request === 'string' ? request : request.url
      const data = (response._data as { data?: { protocolSwitched?: boolean, session?: boolean } } | undefined)?.data

      if (response.status === 401 && !url.includes('/api/session') && !url.includes('/api/_auth')) {
        // No session at all (expired or signed out elsewhere): the mail this
        // browser kept goes too. Other 401s (a mail server refusing the
        // password, one mailbox's OAuth sign-in expiring) keep it
        if (data?.session === false) {
          await forgetAll()
          // The page still thinks it's signed in: without this, /login would send it straight back
          await clear().catch(() => {})
        }
        navigateTo('/login')
      }
      // The server moved a mailbox from JMAP to IMAP (JMAP is down): the app
      // starts over, since its message ids changed. Once a minute at most
      if (response.status === 503 && data?.protocolSwitched) {
        const last = Number(sessionStorage.getItem('citrusmail-protocol-reload') ?? 0)
        if (Date.now() - last < 60_000) return
        sessionStorage.setItem('citrusmail-protocol-reload', String(Date.now()))
        location.reload()
      }
    }
  }) as typeof $fetch
})
