import 'server-only'

import {
  type PerspectiveGrant,
  PerspectiveTokens,
  signPerspectiveCookie,
  verifyPerspectiveCookie as verifyCookie,
} from '@leanprover/workbench-shared/node'

import { getAuthSessionSecret } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'

/** How long a perspective cookie lasts.
 * Every request also rechecks the workbench session it names,
 * so signing out ends the perspective sooner. */
const COOKIE_TTL_MS = 7 * 24 * 60 * 60 * 1000

const g = globalThis as typeof globalThis & { __perspectiveTokens?: PerspectiveTokens }
const tokens = (g.__perspectiveTokens ??= new PerspectiveTokens())

/** The perspective of `viewerId` on `projectId`, created if need be, marked as accessed now. */
export async function ensurePerspective(viewerId: string, projectId: string) {
  return await getDb().projectPerspective.upsert({
    where: { projectId_viewerId: { viewerId, projectId } },
    create: { id: crypto.randomUUID(), viewerId, projectId, lastAccessed: new Date() },
    update: { lastAccessed: new Date() },
  })
}

/** Mint a single-use token admitting `grant`'s viewer to its perspective. */
export function mintPerspectiveToken(grant: PerspectiveGrant): string {
  return tokens.mint(grant)
}

/** Redeem a token on the origin of `perspectiveId`,
 * returning the value of the cookie that admits its holder from then on. */
export function redeemPerspectiveToken(perspectiveId: string, token: string): string | null {
  const grant = tokens.redeem(perspectiveId, token)
  return grant && signPerspectiveCookie(getAuthSessionSecret(), grant, Date.now() + COOKIE_TTL_MS)
}

/** The grant a perspective cookie carries, if it is valid on the origin of `perspectiveId`. */
export function verifyPerspectiveCookie(perspectiveId: string, cookie: string): PerspectiveGrant | null {
  return verifyCookie(getAuthSessionSecret(), perspectiveId, cookie)
}
