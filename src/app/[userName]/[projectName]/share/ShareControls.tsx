'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { startTransition } from 'react'

import { AvatarIcon } from '@/app/components/AvatarIcon'
import { ErrorBox } from '@/app/components/ErrorBox'
import { useServerAction } from '@/lib/client/util'

import { setVisibility, shareWithUser, unshareUser } from './actions'

export interface Collaborator {
  id: string
  name: string
  displayName: string | null
  image: string | null
}

interface ShareControlsProps {
  userName: string
  projectName: string
  isPublic: boolean
  /** Whether the server currently lets anyone but the owner access a project. */
  sharingEnabled: boolean
  collaborators: Collaborator[]
}

const revokeWarning = '(Users who are currently accessing the project may retain access until they disconnect.)'

export function ShareControls({ userName, projectName, isPublic, sharingEnabled, collaborators }: ShareControlsProps) {
  const router = useRouter()
  const refresh = () => router.refresh()
  const [visibilityError, visibilityAction, visibilityPending] = useServerAction(setVisibility, refresh)
  const [shareError, shareAction, sharePending] = useServerAction(shareWithUser, refresh)
  const [unshareError, unshareAction, unsharePending] = useServerAction(unshareUser, refresh)
  const target = { userName, projectName }

  return (
    <>
      <section>
        <h2>Everyone</h2>
        <p>
          {isPublic
            ? 'This project is public: any logged-in user can open and edit it.'
            : 'This project is private: only you and the users listed below can open and edit it.'}
        </p>
        {(sharingEnabled || isPublic) && (
          <button
            disabled={visibilityPending}
            onClick={() => {
              const question = isPublic
                ? `Revoke public access to "${projectName}"? ${revokeWarning}`
                : `Make "${projectName}" public? Any logged-in user will be able to open and edit it.`
              if (!confirm(question)) return
              startTransition(() => visibilityAction({ ...target, isPublic: !isPublic }))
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
        {collaborators.length > 0 && (
          <ul className='action-list'>
            {collaborators.map(user => (
              <li key={user.id}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <AvatarIcon user={user} />
                  <Link href={`/${user.name}`}>{user.displayName ?? user.name}</Link>
                  {user.displayName && <code>{user.name}</code>}
                </div>
                <div />
                <div className='actions'>
                  <button
                    className='delete'
                    disabled={unsharePending}
                    onClick={() => {
                      if (!confirm(`Stop sharing "${projectName}" with ${user.name}? ${revokeWarning}`)) return
                      startTransition(() => unshareAction({ ...target, targetUserId: user.id }))
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {unshareError && <ErrorBox>{unshareError}</ErrorBox>}

        {sharingEnabled && (
          <form action={shareAction} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type='hidden' name='userName' value={userName} />
            <input type='hidden' name='projectName' value={projectName} />
            <input name='targetUserName' type='text' placeholder='Username' required disabled={sharePending} />
            <button type='submit' disabled={sharePending}>
              Share
            </button>
          </form>
        )}
        {shareError && <ErrorBox>{shareError}</ErrorBox>}
      </section>
    </>
  )
}
