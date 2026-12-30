'use server'

import { invitedEmail, zInviteCode, zValidatePassword, zValidateUserName } from '@leanprover/workbench-shared'
import { hashPassword } from 'better-auth/crypto'
import { headers } from 'next/headers'
import z from 'zod'

import { addCredentialUserInTx, getAuth, getUserSession } from '@/lib/server/auth'
import { getDb } from '@/lib/server/db'
import { checkUsername } from '@/lib/server/username'
import { isInviteCodeActive, submitAction } from '@/lib/server/util'
import { type ActionResponse } from '@/lib/util'

const INVALID_INVITE_ERROR = 'This invitation link is invalid or has expired.'

class RegistrationError extends Error {}

const zRegisterWithInvite = z
  .object({
    code: zInviteCode,
    username: zValidateUserName,
    displayName: z.string().trim().max(256, 'Display name is too long').optional(),
    password: zValidatePassword,
    confirmPassword: zValidatePassword,
  })
  .refine(data => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })

export const registerWithInvite = submitAction(
  zRegisterWithInvite,
  async ({ code, username, displayName, password }): Promise<ActionResponse<{ username: string }>> => {
    if (await getUserSession()) {
      return { error: 'You are already signed in.' }
    }

    // Validate code before username to prevent enumerating usernames.
    const invite = await getDb().inviteCode.findUnique({ where: { code } })
    if (!invite || !isInviteCodeActive(invite, new Date())) {
      return { error: INVALID_INVITE_ERROR }
    }

    const usernameCheck = await checkUsername(username)
    if ('error' in usernameCheck) return usernameCheck

    const email = invitedEmail(username, code)
    const hashedPassword = await hashPassword(password)

    try {
      await getDb().$transaction(async tx => {
        const now = new Date()
        // Optimistically claim a use of the invite code.
        // This is rolled back if the transaction fails later.
        const claimed = await tx.inviteCode.updateMany({
          where: {
            code,
            AND: [
              { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
              { OR: [{ maxUses: null }, { usedCount: { lt: tx.inviteCode.fields.maxUses } }] },
            ],
          },
          data: { usedCount: { increment: 1 } },
        })
        if (claimed.count !== 1) {
          throw new RegistrationError(INVALID_INVITE_ERROR)
        }

        const created = await addCredentialUserInTx(tx, {
          name: username,
          email,
          displayName,
          hashedPassword,
          isAdmin: false,
        })
        if (!created) {
          // Must throw; early return would commit prior successful operations.
          throw new RegistrationError('Username is not available.')
        }
      })
    } catch (e) {
      if (e instanceof RegistrationError) {
        return { error: e.message }
      }
      throw e
    }

    const auth = await getAuth()
    await auth.api.signInEmail({ headers: await headers(), body: { email, password } })
    return { ok: { username } }
  },
)
