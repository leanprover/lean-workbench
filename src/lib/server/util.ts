import 'server-only'

import { parseWithZod } from '@conform-to/zod/v4'
import { notFound } from 'next/navigation'
import type z from 'zod'

import type { ActionResponse } from '@/lib/util'
import type { Project, ProjectRole } from '@/prisma/generated/client'

import { requireAuth, type User } from './auth'
import { getConfig, type ServerConfig } from './config'
import { getDb } from './db'

/** Wrap a server action so that its handler receives only schema-validated input.
 * The raw argument is parsed by {@link schema};
 * on failure the first parser error is returned. */
export function serverAction<S extends z.ZodType, T = void>(
  schema: S,
  handler: (input: z.infer<S>) => Promise<ActionResponse<T>>,
): (raw: z.input<S>) => Promise<ActionResponse<T>> {
  return async raw => {
    const parsed = schema.safeParse(raw)
    if (!parsed.success) return { error: parsed.error.issues[0]!.message }
    return handler(parsed.data)
  }
}

/** Wrap a server action so that it can directly accept `FormData`
 * while its handler will receive only schema-validated input.
 *
 * The [Conform](https://conform.guide/api/zod/parseWithZod) library
 * is used to adapt between `FormData` and the Zod schema.
 */
export function submitAction<S extends z.ZodType, T = void>(
  schema: S,
  handler: (input: z.infer<S>) => Promise<ActionResponse<T>>,
  options: { throwIfInvalid?: boolean } = {},
): (formData: FormData) => Promise<ActionResponse<T>> {
  return async formData => {
    const submission = parseWithZod(formData, {
      schema,
      formatError: (issues: z.core.$ZodIssue[]) => issues[0]!.message,
    })
    if (submission.status !== 'success') {
      const msg = Object.values(submission.error ?? {})[0] ?? `Error validating form submission`
      if (options.throwIfInvalid) throw new Error(msg)
      return { error: msg }
    }
    return handler(submission.value)
  }
}

/** The project fields {@link projectRole} needs, as a Prisma `select`. */
export const projectAccessSelect = {
  userId: true,
  isPublic: true,
  shares: { select: { userId: true, role: true } },
} as const

type ProjectAccess = { userId: string; isPublic: boolean; shares: { userId: string; role: ProjectRole }[] }

/** A role on a project, or ownership, which outranks every role. */
export type HeldRole = ProjectRole | 'owner'

const ROLE_RANK: Record<HeldRole, number> = { view: 1, edit: 2, admin: 3, owner: 4 }

/** Whether {@link held} grants everything {@link role} does. */
export function roleAtLeast(held: HeldRole, role: ProjectRole): boolean {
  return ROLE_RANK[held] >= ROLE_RANK[role]
}

/** The role {@link user} holds on {@link project}, or `null` if they may not access it at all.
 * The owner always holds `owner`; while sharing is enabled on this server,
 * others hold the role the project is shared with them under,
 * or `view` if the project is public. */
export function projectRole(user: { id: string }, project: ProjectAccess): HeldRole | null {
  if (user.id === project.userId) return 'owner'
  if (!getConfig().isPublicProjectSharingEnabled) return null
  const share = project.shares.find(s => s.userId === user.id)
  if (share) return share.role
  return project.isPublic ? 'view' : null
}

/** Check that a perspective is associated with a user, and that the user can access the project with that perspective */
export async function isPerspectiveValidForUser(userId: string, perspectiveId: string) {
  const perspective = await getDb().projectPerspective.findUnique({
    where: { id: perspectiveId },
    select: { viewerId: true, project: { select: projectAccessSelect } },
  })
  return perspective?.viewerId === userId && projectRole({ id: userId }, perspective.project) !== null
}

/**
 * If a the given User can access <ownerName>/<projectName>,
 * return both the owner and project records along with the role the user holds.
 *
 * Otherwise, return null.
 */
export async function getProjectForViewer(
  sessionUser: User,
  ownerName: string,
  projectName: string,
): Promise<{ owner: User; project: Project; role: HeldRole } | null> {
  const db = getDb()

  const owner = await db.user.findUnique({ where: { name: ownerName } })
  if (!owner) return null

  const project = await db.project.findUnique({
    where: { userId_name: { userId: owner.id, name: projectName } },
    include: { shares: projectAccessSelect.shares },
  })
  if (!project) return null

  const role = projectRole(sessionUser, project)
  if (role === null) return null
  return { owner, project, role }
}

/** Resolve `<userName>/<projectName>` for a route that changes project settings,
 * where the requesting user must be the project's owner or hold the `admin` role on it.
 *
 * Anything the requester may not act on is reported as 404 rather than 403,
 * so the route does not leak the existence of other people's projects. */
export async function requireProjectAdmin(userName: string, projectName: string) {
  const { user } = await requireAuth()
  const found = await getProjectForViewer(user, userName, projectName)
  if (!found || !roleAtLeast(found.role, 'admin')) notFound()
  return found
}

export function getVscUrl(perspectiveId: string, config: ServerConfig = getConfig()) {
  const url = new URL(config.baseUrl)
  url.hostname = `vsc-${perspectiveId}.${url.hostname}`
  return url
}

export function getFilePreviewUrl(projectId: string, pathname: string, config: ServerConfig = getConfig()) {
  const url = new URL(config.baseUrl)
  url.hostname = `file-${projectId}.${url.hostname}`
  url.pathname = pathname
  return url
}
