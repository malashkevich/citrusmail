import { createError, defineEventHandler, getRequestURL, getRouterParam, getValidatedQuery, sendRedirect, useRuntimeConfig, useSession } from 'nuxt/server'
import { z } from 'zod'

const querySchema = z.object({
  email: z.email().max(254).transform(email => email.trim().toLowerCase()).optional(),
  add: z.enum(['1', 'true']).optional()
})

/** The short-lived sealed cookie that ties the callback to this attempt */
export async function oauthAttempt(event: Parameters<typeof useSession>[0]) {
  const secret = String((useRuntimeConfig() as { appSecret?: string }).appSecret ?? '')
  return useSession<{ provider?: OAuthProvider, state?: string, verifier?: string, add?: boolean, email?: string }>(event, {
    name: 'citrusmail-oauth',
    password: `oauth\0${secret}`.padEnd(32, '0'),
    maxAge: 10 * 60,
    cookie: { sameSite: 'lax', httpOnly: true, secure: getRequestURL(event).protocol === 'https:' }
  })
}

export function oauthRedirectUri(event: Parameters<typeof getRequestURL>[0], provider: OAuthProvider) {
  const { origin } = getRequestURL(event)
  return `${origin}/api/oauth/${provider}/callback`
}

/** The provider in the URL, or a 404 when it isn't one or isn't set up here */
export function routeProvider(event: Parameters<typeof getRouterParam>[0]): OAuthProvider {
  const provider = getRouterParam(event, 'provider') ?? ''
  if (!isOAuthProvider(provider)) throw createError({ status: 404, message: 'Unknown sign-in provider.' })
  return provider
}

// Starts Sign in with Microsoft or Google: remembers the attempt in a sealed
// cookie and sends the browser to the provider. Comes back to
// /api/oauth/<provider>/callback
export default defineEventHandler(async (event) => {
  rateLimit(event, 'login', 10)
  const provider = routeProvider(event)
  if (!oauthConfigured(provider)) throw createError({ status: 404, message: `Sign in with ${oauthProvider(provider).name} isn’t set up on this server.` })
  const { email, add } = await getValidatedQuery(event, querySchema)
  if (email) assertAllowedDomain(email)

  const { state, verifier, challenge } = oauthChallenge()
  const attempt = await oauthAttempt(event)
  await attempt.update({ provider, state, verifier, add: !!add, email })
  return sendRedirect(event, oauthAuthorizeUrl(provider, oauthRedirectUri(event, provider), state, challenge, email), 302)
})
