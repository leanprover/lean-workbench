import 'server-only'

import z from 'zod'

import { cookieString, domainCookieOptions, editorCredentialCookieName } from './auth'
import { sealHmac, unsealHmac } from './crypto'
import { getDb } from './db'

const zCredential = z.object({
  userId: z.string(),
  /** Auth session */
  authSessionId: z.string(),
})

export type EditorCredential = z.infer<typeof zCredential>

function mintEditorCredential(credential: EditorCredential) {
  return sealHmac('vsc-access', credential)
}

function verifyEditorCredential(sealed: string): EditorCredential | null {
  const payload = zCredential.safeParse(unsealHmac('vsc-access', sealed))
  if (!payload.success) return null
  return payload.data
}

export function editorCredentialSetCookie(credential: EditorCredential): string {
  return cookieString(editorCredentialCookieName(), mintEditorCredential(credential), domainCookieOptions())
}

/** Return all valid editor credentials stored in cookies.
Checks database and removes any cookies whose sessions are expired or revoked. */
export function getValidatedCredentialCookies(cookieHeader: string) {
  const db = getDb()
  return Promise.all(
    cookieHeader
      .split(';')
      .map(c => c.trim().split('='))
      .map(([name, payload]) => {
        if (name !== editorCredentialCookieName()) return null
        return verifyEditorCredential(payload ?? '')
      })
      .map(async cred => {
        if (!cred) return null
        const session = await db.session.findUnique({
          where: { id: cred.authSessionId, userId: cred.userId, expiresAt: { gte: new Date() } },
          select: { id: true },
        })
        if (!session) return null // Login session not valid (expired, revoked, signed out)
        return cred
      }),
  ).then(results => results.filter(cred => cred !== null))
}
