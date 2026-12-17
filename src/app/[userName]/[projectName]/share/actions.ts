'use server'

import { zProjectName, zUserId, zUserName } from '@leanprover/workbench-shared'
import z from 'zod'

import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { getShardCoordinator } from '@/lib/server/shardConnection'
import { requireProjectOwner, serverAction, submitAction } from '@/lib/server/util'

const zShareTarget = z.object({
  userName: zUserName,
  projectName: zProjectName,
})

const sharingDisabledError = 'Project sharing is disabled on this server.'

/** Make the project accessible to every logged-in user, or to nobody but its owner and the users it is shared with. */
export const setVisibility = serverAction(
  zShareTarget.extend({ isPublic: z.boolean() }),
  async ({ userName, projectName, isPublic }) => {
    const { project } = await requireProjectOwner(userName, projectName)
    if (isPublic && !getConfig().isPublicProjectSharingEnabled) return { error: sharingDisabledError }
    await getDb().project.update({ where: { id: project.id }, data: { isPublic } })
    return { ok: undefined }
  },
)

/** Grant one user, named by username, access to the project. */
export const shareWithUser = submitAction(
  zShareTarget.extend({ targetUserName: zUserName }),
  async ({ userName, projectName, targetUserName }) => {
    const { owner, project } = await requireProjectOwner(userName, projectName)
    if (!getConfig().isPublicProjectSharingEnabled) return { error: sharingDisabledError }

    const db = getDb()
    const target = await db.user.findUnique({ where: { name: targetUserName } })
    if (!target) return { error: `There is no user named "${targetUserName}".` }
    if (target.id === owner.id) return { error: 'You own this project already.' }

    const existing = await db.projectShare.findUnique({
      where: { projectId_userId: { projectId: project.id, userId: target.id } },
    })
    if (existing) return { error: `This project is already shared with ${target.name}.` }

    await db.projectShare.create({ data: { projectId: project.id, userId: target.id } })
    return { ok: undefined }
  },
)

/** Revoke one user's access to the project, closing their editor session if one is open. */
export const unshareUser = serverAction(
  zShareTarget.extend({ targetUserId: zUserId }),
  async ({ userName, projectName, targetUserId }) => {
    const { project } = await requireProjectOwner(userName, projectName)
    const db = getDb()
    await db.projectShare.deleteMany({ where: { projectId: project.id, userId: targetUserId } })

    const perspective = await db.projectPerspective.findUnique({
      where: { projectId_viewerId: { projectId: project.id, viewerId: targetUserId } },
    })
    if (perspective) await getShardCoordinator().killSession(project.id, perspective.id)
    return { ok: undefined }
  },
)
