'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { startTransition, useState } from 'react'

import { AvatarIcon } from '@/app/components/AvatarIcon'
import { ErrorBox } from '@/app/components/ErrorBox'
import { useServerAction } from '@/lib/client/util'

import { setVisibility, shareWithUser, unshareUser } from './actions'
import { UserNameField } from './UserNameField'

interface Collaborator {
  id: string
  name: string
  displayName: string | null
  image: string | null
}

interface ShareControlsProps {
  userName: string
  projectName: string
  isPublic: boolean
  /** Whether the server currently allows making the project public or adding shares. */
  sharingEnabled: boolean
  collaborators: Collaborator[]
}

export function ShareControls({ userName, projectName, isPublic, sharingEnabled, collaborators }: ShareControlsProps) {
  const router = useRouter()
  const refresh = () => router.refresh()
  const [targetUserName, setTargetUserName] = useState('')
  const [shareError, shareAction, sharePending] = useServerAction(shareWithUser, () => {
    setTargetUserName('')
    refresh()
  })
  const [unshareError, unshareAction, unsharePending] = useServerAction(unshareUser, refresh)
  const [visibilityError, visibilityAction, visibilityPending] = useServerAction(setVisibility, refresh)

  return (
    <>
      <section>
        <h2>Everyone</h2>
        <p>
          {isPublic
            ? 'This project is public: any logged-in user can open and edit it.'
            : 'This project is private: only the owner and the users listed below can open it.'}
        </p>
        {(sharingEnabled || isPublic) && (
          <button
            disabled={visibilityPending}
            onClick={() => {
              if (
                isPublic &&
                !confirm(
                  `Revoke public access to "${projectName}"? (Users who are currently accessing the project may retain access until they disconnect.)`,
                )
              )
                return
              startTransition(() => visibilityAction({ userName, projectName, isPublic: !isPublic }))
            }}
          >
            {isPublic ? 'Make private' : 'Make public'}
          </button>
        )}
        {visibilityError && <ErrorBox>{visibilityError}</ErrorBox>}
      </section>

      <section>
        <h2>Specific users</h2>
        {collaborators.length === 0 && <p className='empty'>Not shared with anyone.</p>}
        <ul className='action-list share-list'>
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
                <UserNameField
                  userName={userName}
                  projectName={projectName}
                  value={targetUserName}
                  onChange={setTargetUserName}
                  isDisabled={sharePending}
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
      </section>
    </>
  )
}
