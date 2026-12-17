import { defineEventHandler, getValidatedQuery } from 'nuxt/server'
import { z } from 'zod'

const schema = z.object({ email: z.email() })

// Signs out of one mailbox. The last one out ends the session
export default defineEventHandler(async (event) => {
  const { email } = await getValidatedQuery(event, schema)
  const accounts = await sessionAccounts(event)
  const leaving = accounts.filter(item => item.email === email.toLowerCase())
  const remaining = accounts.filter(item => item.email !== email.toLowerCase())
  // Push stops for it on every browser it was turned on in. Only for the
  // mailbox as signed in here (its identity and server, not just the address):
  // anyone could otherwise turn off someone else's
  for (const account of leaving) await forgetPushFor(account).catch(() => {})
  if (!remaining.length) {
    await clearUserSession(event)
    return { signedOut: true as const }
  }
  return { signedOut: false as const, user: await saveSessionAccounts(event, remaining) }
})
