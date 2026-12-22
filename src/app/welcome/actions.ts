'use server'

import { headers } from 'next/headers'
import z from 'zod'

import { getAuth, getUserSession } from '@/lib/server/auth'
import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'
import { serverAction, submitAction } from '@/lib/server/util'
import { type ActionResponse } from '@/lib/util'

export const confirmUser = submitAction(
  z.object({ accepted: z.boolean().default(false) }),
  async ({ accepted }): Promise<ActionResponse<null>> => {
    const cfg = getConfig()
    const session = await getUserSession()
    if (!session) return { error: 'Not logged in' }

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

export const abandonUser = serverAction(z.null(), async () => {
  const session = await getUserSession()
  if (!session) return { error: 'Not logged in' }
  if (session.user.confirmedAt) return { error: 'This method cannot be used to delete confirmed users.' }

  const { count } = await getDb().user.deleteMany({ where: { id: session.user.id, confirmedAt: null } })
  if (count !== 1) return { error: 'Could not delete user. (Try reloading the page.)' }
  const auth = await getAuth()
  await auth.api.signOut({ headers: await headers() })

  return { ok: null }
})
