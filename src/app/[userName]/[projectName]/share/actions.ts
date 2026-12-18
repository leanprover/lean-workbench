'use server'

import { zProjectName, zUserId, zUserName } from '@leanprover/workbench-shared'
import z from 'zod'

import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { requireProjectOwner, serverAction, submitAction } from '@/lib/server/util'

const zShareTarget = z.object({
  userName: zUserName,
  projectName: zProjectName,
})

const sharingDisabledError = 'Project sharing is disabled on this server.'

/** Make the project accessible to every logged-in user, or only to its owner and the users it is shared with. */
export const setVisibility = serverAction(
  zShareTarget.extend({ isPublic: z.boolean() }),
  async ({ userName, projectName, isPublic }) => {
    const { project } = await requireProjectOwner(userName, projectName)
    if (isPublic && !getConfig().isPublicProjectSharingEnabled) return { error: sharingDisabledError }
    await getDb().project.update({ where: { id: project.id }, data: { isPublic } })
    return { ok: undefined }
  },
)

/** Share the project with one user, named by username. */
export const shareWithUser = submitAction(
  zShareTarget.extend({ targetUserName: zUserName }),
  async ({ userName, projectName, targetUserName }) => {
    const { owner, project } = await requireProjectOwner(userName, projectName)
    if (!getConfig().isPublicProjectSharingEnabled) return { error: sharingDisabledError }

    const db = getDb()
    const target = await db.user.findUnique({ where: { name: targetUserName } })
    if (!target) return { error: `There is no user named "${targetUserName}".` }
    if (target.id === owner.id) return { error: `${target.name} owns this project.` }

    await db.projectShare.upsert({
      where: { projectId_userId: { projectId: project.id, userId: target.id } },
      create: { projectId: project.id, userId: target.id },
      update: {},
    })
    return { ok: undefined }
  },
)

/** Up to 10 users, other than the owner and those the project is already shared with,
 * whose usernames contain {@link query} (case-insensitively). */
export async function searchUsers(raw: z.input<typeof zSearchUsers>) {
  const { userName, projectName, query } = zSearchUsers.parse(raw)
  const { owner, project } = await requireProjectOwner(userName, projectName)
  // Prisma's `contains` is a SQLite `LIKE`, which is case-insensitive for ASCII.
  return getDb().user.findMany({
    where: { name: { contains: query }, id: { not: owner.id }, shares: { none: { projectId: project.id } } },
    select: { id: true, name: true, displayName: true, image: true },
    orderBy: { name: 'asc' },
    take: 10,
  })
}

const zSearchUsers = zShareTarget.extend({ query: z.string().min(2) })

/** Stop sharing the project with one user. */
export const unshareUser = serverAction(
  zShareTarget.extend({ targetUserId: zUserId }),
  async ({ userName, projectName, targetUserId }) => {
    const { project } = await requireProjectOwner(userName, projectName)
    await getDb().projectShare.deleteMany({ where: { projectId: project.id, userId: targetUserId } })
    return { ok: undefined }
  },
)
