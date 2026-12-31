import { zInviteCode } from '@leanprover/workbench-shared'
import Link from 'next/link'

import { ErrorBox } from '@/app/components/ErrorBox'
import { getUserSession } from '@/lib/server/auth'
import { getDb } from '@/lib/server/db'
import { isInviteCodeActive } from '@/lib/server/util'

import { InviteRegisterForm } from './InviteRegisterForm'

export const instant = false

export default async function InvitePage({ params }: { params: Promise<{ code: string }> }) {
  const { code: rawCode } = await params
  const session = await getUserSession()

  if (session) {
    return (
      <div style={{ display: 'grid', gap: 12 }}>
        <p>You are already signed in as {session.user.name}.</p>
        <p>
          <Link href={`/${session.user.name}`}>Go to your projects</Link>
        </p>
      </div>
    )
  }

  const parsed = zInviteCode.safeParse(rawCode)
  const invite = parsed.success
    ? await getDb().inviteCode.findUnique({
        where: { code: parsed.data },
        include: { createdBy: { select: { name: true } } },
      })
    : null

  if (!invite || !isInviteCodeActive(invite, new Date())) {
    return <ErrorBox>This invitation link is invalid or has expired.</ErrorBox>
  }

  return <InviteRegisterForm code={invite.code} invitedBy={invite.createdBy.name} />
}
