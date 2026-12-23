'use server'

import { zUserId } from '@leanprover/workbench-shared'
import { headers } from 'next/headers'
import z from 'zod'

import { getAuth, getUserSession } from '@/lib/server/auth'
import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { serverAction, submitAction } from '@/lib/server/util'
import { type ActionResponse } from '@/lib/util'

export const confirmUser = submitAction(
  z.object({ accepted: z.boolean().default(false), userId: zUserId }),
  async ({ accepted, userId }): Promise<ActionResponse<null>> => {
    const cfg = getConfig()
    const session = await getUserSession()
    if (!session) return { error: 'Not logged in' }
    if (session.user.id !== userId) return { error: "You're signed in as a different user. Reload the page." }

    // If there are terms, you must accept them
    if ((cfg.onboarding?.privacy || cfg.onboarding?.terms) && !accepted) {
      return { error: 'The terms must be accepted' }
    }
    const { count } = await getDb().user.updateMany({
      where: { id: session.user.id, confirmedAt: null },
      data: { confirmedAt: new Date() },
    })
    if (count !== 1) return { error: 'Could not confirm user. (Try reloading the page.)' }
    return { ok: null }
  },
)

export const abandonUser = serverAction(zUserId, async userId => {
  const session = await getUserSession()
  if (!session) return { error: 'Not logged in' }
  if (session.user.id !== userId) return { error: "You're signed in as a different user. Reload the page." }
  if (session.user.confirmedAt) return { error: 'This method cannot be used to delete confirmed users.' }

  const { count } = await getDb().user.deleteMany({ where: { id: session.user.id, confirmedAt: null } })
  if (count !== 1) return { error: 'Could not delete user. (Try reloading the page.)' }
  const auth = await getAuth()
  await auth.api.signOut({ headers: await headers() })

  return { ok: null }
})
