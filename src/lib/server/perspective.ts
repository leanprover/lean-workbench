import 'server-only'

import {
  getProjectDir,
  type PerspectiveGrant,
  PerspectiveTokens,
  signPerspectiveCookie,
  verifyPerspectiveCookie,
} from '@leanprover/workbench-shared/node'
import { cookies, headers } from 'next/headers'

import { getAuthSessionSecret, getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { canAccessProject } from '@/lib/server/util'
import { type AppConfig, detectViews } from '@/lib/server/views'
import type { Project, User } from '@/prisma/generated/client'

/** How long a perspective cookie lasts.
 * Every request also rechecks the workbench session it names,
 * so signing out ends the perspective sooner. */
const COOKIE_TTL_MS = 7 * 24 * 60 * 60 * 1000

const g = globalThis as typeof globalThis & { __perspectiveTokens?: PerspectiveTokens }
const tokens = (g.__perspectiveTokens ??= new PerspectiveTokens())

/** Name of the cookie admitting a viewer to a perspective origin.
 * `__Host-` keeps other perspectives' pages from setting it (see `cookiePrefix` in `auth.ts`). */
function cookieName(): string {
  return getConfig().baseUrl.startsWith('https://') ? '__Host-perspective' : 'perspective'
}

/** The origin serving the perspective `perspectiveId`, a subdomain of `view.` the app's host. */
export function perspectiveOrigin(perspectiveId: string): string {
  const { protocol, host } = new URL(getConfig().baseUrl)
  return `${protocol}//${perspectiveId}.view.${host}`
}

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
 * returning the `Set-Cookie` header value that admits its holder from then on. */
export function redeemPerspectiveToken(perspectiveId: string, token: string): string | null {
  const grant = tokens.redeem(perspectiveId, token)
  if (!grant) return null
  const value = signPerspectiveCookie(getAuthSessionSecret(), grant, Date.now() + COOKIE_TTL_MS)
  const secure = cookieName().startsWith('__Host-') ? '; Secure' : ''
  // `Lax`, since the viewer arrives by a redirect chain that starts on the workbench origin.
  return `${cookieName()}=${value}; Path=/; Max-Age=${COOKIE_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`
}

/** The perspective id Nginx matched in the request's host. */
export async function requestPerspectiveId(): Promise<string> {
  const id = (await headers()).get('x-perspective-id')
  if (!id) throw new Error('Nginx did not supply X-Perspective-Id')
  return id
}

/** The app view that the current request's perspective cookie admits it to,
 * or `null` if the cookie is missing or invalid,
 * the workbench session it names has ended,
 * the viewer can no longer read the project,
 * or the project no longer declares a usable app. */
export async function resolvePerspective(): Promise<{
  viewer: User
  owner: User
  project: Project
  projectDir: string
  config: AppConfig
} | null> {
  const cookie = (await cookies()).get(cookieName())?.value
  if (!cookie) return null
  const grant = verifyPerspectiveCookie(getAuthSessionSecret(), await requestPerspectiveId(), cookie)
  if (!grant) return null

  const db = getDb()
  const session = await db.session.findUnique({ where: { id: grant.sessionId }, include: { user: true } })
  if (!session || session.expiresAt <= new Date()) return null
  const perspective = await db.projectPerspective.findUnique({
    where: { id: grant.perspectiveId },
    include: { project: { include: { user: true } } },
  })
  if (!perspective || perspective.viewerId !== session.userId) return null
  const { project } = perspective
  if (!canAccessProject(session.user, project)) return null

  const projectDir = getProjectDir(project.user, project.id)
  const manifest = await detectViews(projectDir)
  const app = manifest.type === 'declared' ? manifest.views.find(v => v.id === 'app') : undefined
  if (!app || 'error' in app || app.type !== 'app') return null

  return { viewer: session.user, owner: project.user, project, projectDir, config: app.config }
}
