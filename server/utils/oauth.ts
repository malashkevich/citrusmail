import { createHash, randomBytes } from 'node:crypto'
import { useRuntimeConfig } from 'nuxt/server'

/**
 * Sign in with Microsoft or Google: the authorization code flow with PKCE.
 *
 * Microsoft 365 and Outlook.com take no password at all (their IMAP server
 * answers LOGINDISABLED and offers only XOAUTH2). Gmail and Google Workspace
 * still take an app password, but signing in with Google spares people from
 * making one, and Google's CalDAV and CardDAV only accept OAuth.
 *
 * Tokens live in the sealed session cookie like a password would, and are
 * renewed before they expire by requireAccount()
 */

/** Renew this long before the access token expires */
const EARLY = 5 * 60_000

interface ProviderConfig { clientId: string, clientSecret: string, tenant: string }

interface Provider {
  /** Shown to people: "Sign in with Microsoft" */
  name: string
  scopes: string[]
  authorizeUrl: (config: ProviderConfig) => string
  tokenUrl: (config: ProviderConfig) => string
  /** Extra parameters for the authorization request */
  authorizeParams: Record<string, string>
  /** Whether the token endpoint needs the scopes again when renewing */
  refreshScope: boolean
  /** The provider insists on a client secret, even for a desktop app */
  secretRequired: boolean
  imap: IncomingSettings
  smtp: ServerSettings
  caldav?: string
  carddav?: string
}

const PROVIDERS: Record<OAuthProvider, Provider> = {
  microsoft: {
    name: 'Microsoft',
    scopes: ['openid', 'profile', 'email', 'offline_access', 'https://outlook.office.com/IMAP.AccessAsUser.All', 'https://outlook.office.com/SMTP.Send'],
    authorizeUrl: ({ tenant }) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize`,
    tokenUrl: ({ tenant }) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
    authorizeParams: { response_mode: 'query', prompt: 'select_account' },
    refreshScope: true,
    secretRequired: false,
    imap: { protocol: 'imap', host: 'outlook.office365.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' }
  },
  google: {
    name: 'Google',
    // https://mail.google.com/ is the only scope Gmail's IMAP and SMTP accept
    scopes: ['openid', 'email', 'profile', 'https://mail.google.com/', 'https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/carddav'],
    authorizeUrl: () => 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: () => 'https://oauth2.googleapis.com/token',
    // offline + consent: Google only hands out a refresh token when asked for one, and on consent
    authorizeParams: { access_type: 'offline', prompt: 'select_account consent', include_granted_scopes: 'true' },
    refreshScope: false,
    secretRequired: true,
    imap: { protocol: 'imap', host: 'imap.gmail.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
    caldav: 'https://apidata.googleusercontent.com/caldav/v2/',
    carddav: 'https://www.googleapis.com/carddav/v1/principals/'
  }
}

export const isOAuthProvider = (value: string): value is OAuthProvider => value in PROVIDERS
export const oauthProvider = (provider: OAuthProvider) => PROVIDERS[provider]

function config(provider: OAuthProvider): ProviderConfig {
  const raw = (useRuntimeConfig().oauth as Partial<Record<OAuthProvider, Partial<ProviderConfig>>> | undefined)?.[provider] ?? {}
  return { clientId: String(raw.clientId ?? '').trim(), clientSecret: String(raw.clientSecret ?? '').trim(), tenant: String(raw.tenant ?? '').trim() || 'common' }
}

/** Whether this server can sign people in with the provider */
export function oauthConfigured(provider: OAuthProvider): boolean {
  const { clientId, clientSecret } = config(provider)
  return !!clientId && (!PROVIDERS[provider].secretRequired || !!clientSecret)
}

const base64url = (buffer: Buffer) => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** A fresh state and PKCE pair for one sign-in attempt */
export function oauthChallenge() {
  const verifier = base64url(randomBytes(48))
  return { state: base64url(randomBytes(24)), verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) }
}

export function oauthAuthorizeUrl(provider: OAuthProvider, redirectUri: string, state: string, challenge: string, loginHint?: string): string {
  const spec = PROVIDERS[provider]
  const settings = config(provider)
  const url = new URL(spec.authorizeUrl(settings))
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: spec.scopes.join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...spec.authorizeParams,
    ...(loginHint ? { login_hint: loginHint } : {})
  }).toString()
  return url.toString()
}

interface TokenResponse { access_token?: string, refresh_token?: string, expires_in?: number, id_token?: string, error?: string, error_description?: string }

async function tokenRequest(provider: OAuthProvider, body: Record<string, string>): Promise<TokenResponse> {
  const settings = config(provider)
  const response = await guardedFetch(false, 15_000)(PROVIDERS[provider].tokenUrl(settings), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: settings.clientId, ...(settings.clientSecret ? { client_secret: settings.clientSecret } : {}), ...body }).toString()
  })
  const json = await response.json().catch(() => ({})) as TokenResponse
  if (!response.ok || !json.access_token) {
    // Microsoft's description carries trace ids nobody signing in needs
    const description = json.error_description?.split('\n')[0]?.replace(/\s*Trace ID:.*$/i, '').trim()
    throw new Error(description || json.error || `${PROVIDERS[provider].name} answered ${response.status}`)
  }
  return json
}

function tokens(provider: OAuthProvider, json: TokenResponse, previous?: OAuthTokens): OAuthTokens {
  return {
    provider,
    accessToken: json.access_token!,
    // Microsoft usually rotates the refresh token, Google never does: keep the old one when none came
    refreshToken: json.refresh_token || previous?.refreshToken || '',
    expiresAt: Date.now() + Math.max(60, json.expires_in ?? 3600) * 1000,
    secret: previous?.secret ?? randomBytes(32).toString('hex')
  }
}

/** The address of the signed-in mailbox, from the id token returned with the code */
function addressFrom(idToken?: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString('utf8')) as { email?: string, preferred_username?: string, email_verified?: boolean }
    if (payload.email_verified === false) return undefined
    const candidate = (payload.email || payload.preferred_username || '').trim().toLowerCase()
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

/** Trades the code for tokens; the mailbox address comes from the provider, not the form */
export async function oauthExchange(provider: OAuthProvider, code: string, verifier: string, redirectUri: string): Promise<{ email: string, oauth: OAuthTokens }> {
  const { name } = PROVIDERS[provider]
  const json = await tokenRequest(provider, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri })
  const email = addressFrom(json.id_token)
  if (!email) throw new Error(`${name} didn’t say which mailbox was signed in.`)
  if (!json.refresh_token) throw new Error(`${name} didn’t allow staying signed in (no refresh token).`)
  return { email, oauth: tokens(provider, json) }
}

async function oauthRefresh(previous: OAuthTokens): Promise<OAuthTokens> {
  const spec = PROVIDERS[previous.provider]
  const json = await tokenRequest(previous.provider, {
    grant_type: 'refresh_token',
    refresh_token: previous.refreshToken,
    ...(spec.refreshScope ? { scope: spec.scopes.join(' ') } : {})
  })
  return tokens(previous.provider, json, previous)
}

/**
 * The account with a working access token: the same object when the token
 * is fine, a new one after a renewal. Throws when the provider refuses the
 * renewal (revoked, password changed, unused too long): time to sign in again
 */
export async function freshAccount(account: AccountSettings): Promise<AccountSettings> {
  if (!account.oauth || account.oauth.expiresAt - Date.now() > EARLY) return account
  return { ...account, oauth: await oauthRefresh(account.oauth) }
}
