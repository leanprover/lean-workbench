'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { startTransition } from 'react'

import { AvatarIcon } from '@/app/components/AvatarIcon'
import { ErrorBox } from '@/app/components/ErrorBox'
import { useServerAction } from '@/lib/client/util'
import { ProjectRole } from '@/prisma/generated/enums'

import { setShareRole, setVisibility, shareWithUser, unshareUser } from './actions'

export interface Collaborator {
  id: string
  name: string
  displayName: string | null
  image: string | null
  role: ProjectRole
}

interface ShareControlsProps {
  userName: string
  projectName: string
  isPublic: boolean
  /** Whether the server currently lets anyone but the owner access a project. */
  sharingEnabled: boolean
  collaborators: Collaborator[]
}

/** How each {@link ProjectRole} is named in the interface. */
export const ROLE_LABELS: Record<ProjectRole, string> = {
  view: 'read',
  edit: 'edit',
  admin: 'admin',
}

const revokeWarning = '(Users who are currently accessing the project may retain access until they disconnect.)'

function RoleOptions() {
  return Object.values(ProjectRole).map(role => (
    <option key={role} value={role}>
      {ROLE_LABELS[role]}
    </option>
  ))
}

export function ShareControls({ userName, projectName, isPublic, sharingEnabled, collaborators }: ShareControlsProps) {
  const router = useRouter()
  const refresh = () => router.refresh()
  const [visibilityError, visibilityAction, visibilityPending] = useServerAction(setVisibility, refresh)
  const [shareError, shareAction, sharePending] = useServerAction(shareWithUser, refresh)
  const [roleError, roleAction, rolePending] = useServerAction(setShareRole, refresh)
  const [unshareError, unshareAction, unsharePending] = useServerAction(unshareUser, refresh)
  const target = { userName, projectName }
  const rowPending = rolePending || unsharePending

  return (
    <>
      <section>
        <h2>Everyone</h2>
        <p>
          {isPublic
            ? 'This project is public: any logged-in user can view it. Only the users listed below can edit it.'
            : 'This project is private: only the owner and the users listed below can open it.'}
        </p>
        {(sharingEnabled || isPublic) && (
          <button
            disabled={visibilityPending}
            onClick={() => {
              const question = isPublic
                ? `Revoke public access to "${projectName}"? ${revokeWarning}`
                : `Make "${projectName}" public? Any logged-in user will be able to view it.`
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
        {(collaborators.length > 0 || sharingEnabled) && (
          <ul className='action-list collaborators'>
            {collaborators.map(user => (
              <li key={user.id}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <AvatarIcon user={user} />
                  <Link href={`/${user.name}`}>{user.displayName ?? user.name}</Link>
                  {user.displayName && <code>{user.name}</code>}
                </div>
                <select
                  className='role-select'
                  value={user.role}
                  disabled={rowPending}
                  onChange={e => {
                    const role = e.target.value as ProjectRole
                    startTransition(() => roleAction({ ...target, targetUserId: user.id, role }))
                  }}
                >
                  <RoleOptions />
                </select>
                <div className='actions'>
                  <button
                    className='delete'
                    disabled={rowPending}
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
                  <select className='role-select' name='role' defaultValue={ProjectRole.view} disabled={sharePending}>
                    <RoleOptions />
                  </select>
                  <div className='actions'>
                    <button type='submit' disabled={sharePending}>
                      Share
                    </button>
                  </div>
                </form>
              </li>
            )}
          </ul>
        )}
        {(roleError ?? unshareError) && <ErrorBox>{roleError ?? unshareError}</ErrorBox>}
        {shareError && <ErrorBox>{shareError}</ErrorBox>}
      </section>
    </>
  )
}
