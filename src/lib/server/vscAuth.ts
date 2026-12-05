import 'server-only'

import z from 'zod'

import { isHttps } from './auth'
import { getConfig } from './config'
import { sealHmac, unsealHmac } from './crypto'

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

function editorCredentialCookieName() {
  return isHttps() ? '__Secure-workbench-vsc' : 'workbench-vsc'
}

export function editorCredentialSetCookie(credential: EditorCredential): string {
  return [
    `${editorCredentialCookieName()}=${mintEditorCredential(credential)}`,
    `Domain=${new URL(getConfig().baseUrl).hostname}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    ...(isHttps() ? ['Secure'] : []),
  ].join('; ')
}

/** Return all valid editor credentials stored in cookies */
export function getValidatedCredentialCookies(cookieHeader: string) {
  return cookieHeader
    .split(';')
    .map(c => c.trim().split('='))
    .map(([name, payload]) => {
      if (name !== editorCredentialCookieName()) return null
      return verifyEditorCredential(payload ?? '')
    })
    .filter(cred => cred !== null)
}
