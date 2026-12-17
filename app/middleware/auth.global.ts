export default defineNuxtRouteMiddleware(async (to) => {
  const { loggedIn, session, fetch } = useUserSession()

  if (!loggedIn.value) {
    await fetch()
    // The server answered that there's no session (a failed request leaves
    // it null): what this browser kept of a mailbox signed out of goes
    if (import.meta.client && session.value && !loggedIn.value) await forgetAll()
  }

  if (to.path === '/login') {
    // Signed in, the sign-in page is only for adding another mailbox
    return loggedIn.value && !to.query.add ? navigateTo('/mail/INBOX') : undefined
  }

  if (!loggedIn.value) {
    return navigateTo('/login')
  }
})
