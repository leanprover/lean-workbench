'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { startTransition } from 'react'

import { AvatarIcon } from '@/app/components/AvatarIcon'
import { ErrorBox } from '@/app/components/ErrorBox'
import { useServerAction } from '@/lib/client/util'

import { shareWithUser, unshareUser } from './actions'

interface Collaborator {
  id: string
  name: string
  displayName: string | null
  image: string | null
}

interface ShareControlsProps {
  userName: string
  projectName: string
  /** Whether the server currently allows adding shares. */
  sharingEnabled: boolean
  collaborators: Collaborator[]
}

export function ShareControls({ userName, projectName, sharingEnabled, collaborators }: ShareControlsProps) {
  const router = useRouter()
  const refresh = () => router.refresh()
  const [shareError, shareAction, sharePending] = useServerAction(shareWithUser, refresh)
  const [unshareError, unshareAction, unsharePending] = useServerAction(unshareUser, refresh)

  return (
    <>
      {collaborators.length === 0 && <p className='empty'>Not shared with anyone.</p>}
      <ul className='action-list'>
        {collaborators.map(user => (
          <li key={user.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <AvatarIcon user={user} />
              <Link href={`/${user.name}`}>{user.displayName ?? user.name}</Link>
              {user.displayName && <code>{user.name}</code>}
            </div>
            <div className='actions'>
              <button
                className='delete'
                disabled={unsharePending}
                onClick={() => {
                  if (
                    !confirm(
                      `Stop sharing "${projectName}" with ${user.name}? (They may retain access until they disconnect.)`,
                    )
                  )
                    return
                  startTransition(() => unshareAction({ userName, projectName, targetUserId: user.id }))
                }}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
        {sharingEnabled && (
          <li>
            <form action={shareAction} style={{ display: 'contents' }}>
              <input type='hidden' name='userName' value={userName} />
              <input type='hidden' name='projectName' value={projectName} />
              <input
                name='targetUserName'
                type='text'
                placeholder='Username'
                required
                disabled={sharePending}
                style={{ width: '100%' }}
              />
              <div className='actions'>
                <button type='submit' disabled={sharePending}>
                  Share
                </button>
              </div>
            </form>
          </li>
        )}
      </ul>
      {(shareError ?? unshareError) && <ErrorBox>{shareError ?? unshareError}</ErrorBox>}
    </>
  )
}
