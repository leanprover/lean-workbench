import 'server-only'

import { parseWithZod } from '@conform-to/zod/v4'
import { notFound } from 'next/navigation'
import type z from 'zod'

import type { ActionResponse } from '@/lib/util'
import type { Project } from '@/prisma/generated/client'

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

/** The project fields {@link canAccessProject} needs, as a Prisma `select`. */
export const projectAccessSelect = { userId: true, isPublic: true, shares: { select: { userId: true } } } as const

type ProjectAccess = { userId: string; isPublic: boolean; shares: { userId: string }[] }

/** Whether {@link user} may open, read and edit {@link project}:
 * the owner always may; others only while sharing is enabled on this server,
 * and only if the project is public or shared with them. */
export function canAccessProject(user: { id: string }, project: ProjectAccess): boolean {
  if (user.id === project.userId) return true
  if (!getConfig().isPublicProjectSharingEnabled) return false
  return project.isPublic || project.shares.some(share => share.userId === user.id)
}

/** Check that a perspective is associated with a user, and that the user can access the project with that perspective */
export async function isPerspectiveValidForUser(userId: string, perspectiveId: string) {
  const perspective = await getDb().projectPerspective.findUnique({
    where: { id: perspectiveId },
    select: { viewerId: true, project: { select: projectAccessSelect } },
  })
  return perspective?.viewerId === userId && canAccessProject({ id: userId }, perspective.project)
}

/**
 * If a the given User can access <ownerName>/<projectName>,
 * return both the owner and project records.
 *
 * Otherwise, return null.
 */
export async function getProjectForViewer(
  sessionUser: User,
  ownerName: string,
  projectName: string,
): Promise<{ owner: User; project: Project } | null> {
  const db = getDb()

  const owner = await db.user.findUnique({ where: { name: ownerName } })
  if (!owner) return null

  const project = await db.project.findUnique({
    where: { userId_name: { userId: owner.id, name: projectName } },
    include: { shares: projectAccessSelect.shares },
  })
  if (!project) return null

  if (canAccessProject(sessionUser, project)) return { owner, project }
  return null
}

/** Resolve `<userName>/<projectName>` for an owner-only route,
 * where the requesting user must be the project's owner.
 *
 * Anything the requester may not act on is reported as 404 rather than 403,
 * so the route does not leak the existence of other people's projects. */
export async function requireProjectOwner(userName: string, projectName: string) {
  const { user: viewer } = await requireAuth()
  const db = getDb()
  const owner = await db.user.findUnique({ where: { name: userName } })
  if (!owner || owner.id !== viewer.id) notFound()
  const project = await db.project.findUnique({
    where: { userId_name: { userId: owner.id, name: projectName } },
  })
  if (!project) notFound()
  return { owner, project }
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
