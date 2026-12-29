import { AvatarIcon } from '@/app/components/AvatarIcon'
import { requireAuth } from '@/lib/server/auth'
import { getDb } from '@/lib/server/db'

import { EditAvatar, type EditAvatarAction } from './EditAvatar'
import { RenameUser } from './RenameUser'

export const instant = false
export default async function SettingsPage() {
  const session = await requireAuth()
  const hasGitHubAccount = !!(await getDb().account.findFirst({
    where: { userId: session.user.id, providerId: 'github' },
    select: { id: true },
  }))
  const editAvatarAction: EditAvatarAction | null = session.user.image
    ? 'clear'
    : hasGitHubAccount
      ? 'fromGithub'
      : null

  return (
    <>
      <h1>User settings</h1>
      <div style={{ display: 'grid', gap: '1rem', gridTemplateColumns: '1fr max-content' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ borderBottom: '1px solid #e4ebf3', paddingBlock: 4 }}>
            Username: <code>{session.user.name}</code>
          </div>
          <RenameUser user={session.user} />
        </div>
        <div>
          <div style={{ position: 'relative' }}>
            <AvatarIcon user={session.user} size={128} />
            {editAvatarAction && (
              <div style={{ position: 'absolute', right: 0, bottom: 0 }}>
                <EditAvatar action={editAvatarAction} />
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
