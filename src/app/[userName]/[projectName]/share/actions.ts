'use server'

import { zProjectName, zUserId, zUserName } from '@leanprover/workbench-shared'
import z from 'zod'

import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { getShardCoordinator } from '@/lib/server/shardConnection'
import { requireProjectAdmin, serverAction, submitAction } from '@/lib/server/util'
import { ProjectRole } from '@/prisma/generated/client'

const zShareTarget = z.object({
  userName: zUserName,
  projectName: zProjectName,
})

const zProjectRole = z.enum(ProjectRole)

const sharingDisabledError = 'Project sharing is disabled on this server.'

/** Close the editor session `userId` has open on the project, if any,
 * so that their next visit starts one that reflects their current role. */
async function killViewerSession(projectId: string, userId: string) {
  const perspective = await getDb().projectPerspective.findUnique({
    where: { projectId_viewerId: { projectId, viewerId: userId } },
  })
  if (perspective) await getShardCoordinator().killSession(projectId, perspective.id)
}

/** Make the project viewable by every logged-in user, or only by its owner and the users it is shared with. */
export const setVisibility = serverAction(
  zShareTarget.extend({ isPublic: z.boolean() }),
  async ({ userName, projectName, isPublic }) => {
    const { project } = await requireProjectAdmin(userName, projectName)
    if (isPublic && !getConfig().isPublicProjectSharingEnabled) return { error: sharingDisabledError }
    await getDb().project.update({ where: { id: project.id }, data: { isPublic } })
    return { ok: undefined }
  },
)

/** Grant one user, named by username, a role on the project. */
export const shareWithUser = submitAction(
  zShareTarget.extend({ targetUserName: zUserName, role: zProjectRole }),
  async ({ userName, projectName, targetUserName, role }) => {
    const { owner, project } = await requireProjectAdmin(userName, projectName)
    if (!getConfig().isPublicProjectSharingEnabled) return { error: sharingDisabledError }

    const db = getDb()
    const target = await db.user.findUnique({ where: { name: targetUserName } })
    if (!target) return { error: `There is no user named "${targetUserName}".` }
    if (target.id === owner.id) return { error: `${target.name} owns this project.` }

    const existing = await db.projectShare.findUnique({
      where: { projectId_userId: { projectId: project.id, userId: target.id } },
    })
    if (existing) return { error: `This project is already shared with ${target.name}.` }

    await db.projectShare.create({ data: { projectId: project.id, userId: target.id, role } })
    return { ok: undefined }
  },
)

/** Change the role one user holds on the project. */
export const setShareRole = serverAction(
  zShareTarget.extend({ targetUserId: zUserId, role: zProjectRole }),
  async ({ userName, projectName, targetUserId, role }) => {
    const { project } = await requireProjectAdmin(userName, projectName)
    await getDb().projectShare.update({
      where: { projectId_userId: { projectId: project.id, userId: targetUserId } },
      data: { role },
    })
    await killViewerSession(project.id, targetUserId)
    return { ok: undefined }
  },
)

/** Revoke one user's role on the project. */
export const unshareUser = serverAction(
  zShareTarget.extend({ targetUserId: zUserId }),
  async ({ userName, projectName, targetUserId }) => {
    const { project } = await requireProjectAdmin(userName, projectName)
    await getDb().projectShare.deleteMany({ where: { projectId: project.id, userId: targetUserId } })
    await killViewerSession(project.id, targetUserId)
    return { ok: undefined }
  },
)
