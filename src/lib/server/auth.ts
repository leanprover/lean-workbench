import 'server-only'

import {
  adminEmail,
  devModePassword,
  findSuitableLabelName,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '@leanprover/workbench-shared'
import { isDevMode } from '@leanprover/workbench-shared/node'
import { betterAuth, type CookieOptions, generateId, type SocialProviders } from 'better-auth'
import { prismaAdapter } from 'better-auth/adapters/prisma'
import { createAuthMiddleware } from 'better-auth/api'
import { hashPassword } from 'better-auth/crypto'
import { nextCookies } from 'better-auth/next-js'
import crypto from 'crypto'
import { io } from 'next/cache'
import { headers } from 'next/headers'
import { forbidden, redirect, unauthorized } from 'next/navigation'

import { getConfig, hasGitHubAuth, saveConfig, type ServerConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import type { Prisma } from '@/prisma/generated/client'

import { isAvailableUsername } from './username'

async function ensureAdminUserExists() {
  const config = getConfig()

  if (config.initAdminPassword) {
    const adminAdded = await addCredentialUser('admin', adminEmail, config.initAdminPassword, true)
    if (adminAdded) {
      console.log(`Created admin user with the config file's initAdminPassword`)
      delete config.initAdminPassword
      await saveConfig()
    } else {
      console.warn('The config still contains initAdminPassword, but the admin user exists')
    }
  } else if (isDevMode()) {
    if (await addCredentialUser('admin', adminEmail, devModePassword, true)) {
      console.log('Created admin user with dev mode password')
    }
  }
}

export function isHttps(config: ServerConfig = getConfig()) {
  return config.baseUrl.startsWith('https://')
}

/**
 * `__Host-` cookies are accepted by the browser only when they are `Secure`,
 * carry `Path=/` and no `Domain`, and are then sent only to the exact host that set them.
 * The prefix also reserves the name: no other host can set a cookie by that name
 * for this one, which a document published on a sibling hostname could otherwise do.
 * This prevents untrusted content hosted on subdomains of `baseUrl`
 * from setting the better-auth cookie ("cookie tossing").
 * See https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies#cookie_prefixes.
 * `Secure` cookies need HTTPS, so a plain-HTTP instance keeps unprefixed names.
 */
export function cookiePrefix(config: ServerConfig = getConfig()) {
  if (isHttps(config)) return '__Host-better-auth'
  return 'better-auth'
}

export function editorCredentialCookieName() {
  return isHttps() ? '__Secure-workbench-vsc' : 'workbench-vsc'
}

/** Cookie options for custom cookies that can appear in the root domain or on subdomains
(Currently, this is only the editor credential cookie.) */
export function domainCookieOptions(
  options: Omit<CookieOptions, 'prefix' | 'expires'> = {},
): Omit<CookieOptions, 'prefix' | 'expires'> {
  return {
    domain: new URL(getConfig().baseUrl).hostname,
    path: '/',
    httpOnly: true,
    sameSite: 'strict',
    secure: isHttps(),
    ...options,
  }
}

export function cookieString(name: string, value: string, options: Omit<CookieOptions, 'prefix' | 'expires'>) {
  return [[name, value], ...Object.entries(options)]
    .map(([k, v]) => (k === 'maxAge' ? `Max-Age=${v}` : typeof v === 'string' ? `${k}=${v}` : v === true ? k : null))
    .filter(kv => kv !== null)
    .join('; ')
}

async function createAuth() {
  const config = getConfig()
  const socialProviders: SocialProviders = {}

  if (hasGitHubAuth(config)) {
    socialProviders.github = {
      clientId: config.githubAuth.clientId,
      clientSecret: config.githubAuth.clientSecret,
      disableDefaultScope: true,
      scope: ['user:email'], // better-auth default scope also has read:user, which we don't need
      mapProfileToUser: profile => {
        return {
          // `better-auth` stores the display name (`profile.name`) in `name` by default;
          // we store the username instead.
          name: profile.login,
          displayName: profile.name,
        }
      },
    }
  }

  if (!config.authSessionSecret) {
    console.log('Generating new authentication session secret..')
    config.authSessionSecret = crypto.randomBytes(32).toString('hex')
    await saveConfig()
  }

  const auth = betterAuth({
    database: prismaAdapter(getDb(), { provider: 'sqlite' }),
    secret: config.authSessionSecret,
    account: {
      accountLinking: {
        // Account login is associated with the *github account* I used to log in.
        // A different github account with the same verified email
        // (or another social provider with the same verified email)
        // is not sufficient for logging in.
        disableImplicitLinking: true,
      },
    },
    hooks: {
      after: createAuthMiddleware(async ctx => {
        if (ctx.path.startsWith('/sign-out')) {
          ctx.setCookie(editorCredentialCookieName(), '', domainCookieOptions({ maxAge: 0 }))
        }
      }),
    },

    advanced: {
      // better-auth prepends `__Secure-` of its own when `useSecureCookies` is on,
      // leaving `__Host-` in the middle of the name, where it means nothing.
      // So we turn that off and set the `Secure` attribute directly.
      useSecureCookies: false,
      cookiePrefix: cookiePrefix(config),
      defaultCookieAttributes: { secure: config.baseUrl.startsWith('https://') },
    },
    disabledPaths: [
      // Lets users change their account username;
      // we need server-side control over structure and uniqueness of usernames.
      '/update-user',
      // These are simply unused at present; new plugins and upgrades may make this list incomplete.
      // If there's a reason to call these client-side, remove them from the list.
      '/account-info',
      '/get-access-token',
      '/link-social',
      '/list-accounts',
      '/list-sessions',
      '/refresh-token',
      '/revoke-other-sessions',
      '/revoke-session',
      '/revoke-sessions',
      '/update-session',
      '/unlink-account',
      '/verify-password',
    ],
    databaseHooks: {
      user: {
        create: {
          before: async user => {
            if (getConfig().registrationMode === 'restricted') {
              const allowed = await getDb().allowedGitHubUser.findUnique({
                where: { githubUsername: user.name },
              })
              if (!allowed) return false
            }
            return { data: { ...user, name: await findSuitableLabelName(user.name, isAvailableUsername) } }
          },
        },
      },
    },
    user: {
      additionalFields: {
        isAdmin: {
          type: 'boolean',
          required: true,
          defaultValue: false,
          input: false,
        },
        displayName: {
          type: 'string',
          required: false,
          input: true,
        },
        confirmedAt: {
          type: 'date',
          required: false,
          input: false,
        },
        // NOTE: non-scalar fields cannot be encoded here.
        // We read them via Prisma when needed.
      },
    },
    // Email authentication
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // Email accounts can only be created by direct DB access
      disableSignUp: true,
    },

    socialProviders,
    baseURL: config.baseUrl,
    trustedOrigins: isDevMode()
      ? /* allow anything in dev mode */ req => [req?.headers.get('origin')]
      : /* require the configured public URL */ [config.baseUrl],
    onAPIError: {
      // Redirect to /login with an error search param if something goes wrong,
      // e.g. the GitHub username is not on the allowlist.
      errorURL: '/login',
    },
    plugins: [nextCookies()],
  })

  return auth
}

/** Create a user with a `providerId="credential"` account in the Prisma transaction {@link tx}.
 * Return the new user record, or `null` if a user with this {@link name} or {@link email} already exists.
 *
 * Relies on implementation details of better-auth.
 * Needed because better-auth exposes no way to manage accounts "as an admin",
 * i.e., bypassing `disableSignUp` and setting `additionalFields` where `input: false`. */
export async function addCredentialUserInTx(
  tx: Prisma.TransactionClient,
  {
    name,
    email,
    displayName,
    isAdmin,
    confirmedAt,
    hashedPassword,
  }: {
    name: string
    email: string
    displayName?: string
    isAdmin: boolean
    confirmedAt?: Date
    hashedPassword: string
  },
) {
  const [byName, byEmail] = await Promise.all([
    tx.user.findUnique({ where: { name } }),
    tx.user.findUnique({ where: { email } }),
  ])
  if (byName || byEmail) return null

  const userId = generateId(32)
  const newUser = await tx.user.create({
    data: {
      id: userId,
      name,
      email,
      displayName: displayName ?? null,
      isAdmin,
      confirmedAt: confirmedAt ?? null,
    },
  })
  const accountId = generateId(32)
  await tx.account.create({
    data: {
      id: accountId,
      userId,
      accountId: userId /* better-auth convention */,
      providerId: 'credential',
      password: hashedPassword,
    },
  })
  return newUser
}

/** Create a user with a `providerId="credential"` account by directly modifying the database.
 * Return `true` if added, `false` if a user with this {@link name} or {@link email} already exists.
 *
 * This function should only be used for hardcoded accounts: `admin` and `devN`.
 * The added user is not provisional, i.e., has the current instant as `confirmedAt`. */
export async function addCredentialUser(name: string, email: string, password: string, isAdmin: boolean) {
  const db = getDb()
  const hashedPassword = await hashPassword(password)
  const now = new Date()
  const createdUser = await db.$transaction(tx =>
    addCredentialUserInTx(tx, { name, email, isAdmin, confirmedAt: now, hashedPassword }),
  )

  return !!createdUser
}

export type AuthInstance = Awaited<ReturnType<typeof createAuth>>
export type SessionAndUser = AuthInstance['$Infer']['Session']
export type Session = SessionAndUser['session']
export type User = SessionAndUser['user']

const g = globalThis as typeof globalThis & {
  __auth?: AuthInstance
}

/** (Re)initialize the authentication state. */
export async function initAuth(): Promise<void> {
  await ensureAdminUserExists()
  g.__auth = await createAuth()
}

export async function getAuth(): Promise<AuthInstance> {
  if (!g.__auth) await initAuth()
  return g.__auth!
}

/** Check for an authenticated user. Returns `null` if not logged in. */
export async function getUserSession(): Promise<null | SessionAndUser> {
  await io()
  const auth = await getAuth()
  const session = await auth.api.getSession({ headers: await headers() })
  if (!session) return null
  return session
}

/** Require an authenticated user. Throws `unauthorized()` if not logged in. */
export async function requireAuth(): Promise<SessionAndUser> {
  const auth = await getUserSession()
  if (!auth) unauthorized()
  if (!auth.user.confirmedAt) redirect('/welcome')
  return auth
}

/** Require an admin user. Throws `unauthorized()` if not logged in, `forbidden()` if not admin. */
export async function requireAdmin() {
  const session = await requireAuth()
  if (!session.user.isAdmin) forbidden()
  return session
}

/** The oauth secret is sensitive, the oauth client ID can be shown directly in admin settings */
export async function getOAuthConfig() {
  const config = getConfig()
  return {
    clientId: config.githubAuth?.clientId ?? '',
  }
}
