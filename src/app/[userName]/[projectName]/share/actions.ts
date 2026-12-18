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

/** Share the project with one user, named by username. */
export const shareWithUser = submitAction(
  zShareTarget.extend({ targetUserName: zUserName }),
  async ({ userName, projectName, targetUserName }) => {
    const { owner, project } = await requireProjectOwner(userName, projectName)
    if (!getConfig().isPublicProjectSharingEnabled) return { error: 'Project sharing is disabled on this server.' }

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

/** Stop sharing the project with one user. */
export const unshareUser = serverAction(
  zShareTarget.extend({ targetUserId: zUserId }),
  async ({ userName, projectName, targetUserId }) => {
    const { project } = await requireProjectOwner(userName, projectName)
    await getDb().projectShare.deleteMany({ where: { projectId: project.id, userId: targetUserId } })
    return { ok: undefined }
  },
)
