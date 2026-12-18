'use client'

import { type Route } from 'next'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { startTransition, useState } from 'react'
import { Button, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components'

import { MenuLinkItem } from '@/app/components/MenuLinkItem'
import { useServerAction } from '@/lib/client/util'
import { useConfigCtx } from '@/lib/contexts'

import { deleteProject, renameProject, toggleVisibility } from './actions'
import { ShowProjectDates } from './ShowProjectDates'

interface ProjectRowProps {
  projectId: string
  name: string
  isPublic: boolean
  isShared: boolean
  username: string
  /** Whether the project declares a publish manifest; if not, it has no publish page to link to. */
  canPublish: boolean
  createdAt: Date
  lastAccessed: Date | null
}

export function ProjectRow({
  projectId,
  name,
  isPublic,
  isShared,
  username,
  canPublish,
  createdAt,
  lastAccessed,
}: ProjectRowProps) {
  const router = useRouter()
  const [renaming, setRenaming] = useState(false)
  const cfg = useConfigCtx()

  const [renameError, renameAction, renamePending] = useServerAction(renameProject, () => {
    setRenaming(false)
    router.refresh()
  })

  const [deleteError, deleteAction, deletePending] = useServerAction(deleteProject, () => router.refresh())

  const [visibilityError, visibilityAction, visibilityPending] = useServerAction(toggleVisibility, () =>
    router.refresh(),
  )

  if (renaming) {
    return (
      <form action={renameAction} style={{ display: 'contents' }}>
        <div style={{ overflowX: 'visible', textBox: 'normal' }}>
          <input type='hidden' name='projectId' value={projectId} />
          <input
            name='name'
            type='text'
            defaultValue={name}
            onKeyDown={e => {
              if (e.key === 'Escape') setRenaming(false)
            }}
            placeholder='Project name'
            style={{ width: '100%' }}
            disabled={renamePending}
            autoFocus
          />
        </div>
        <div className='actions'>
          <button type='submit' disabled={renamePending}>
            Save
          </button>
          <button type='button' onClick={() => setRenaming(false)} disabled={renamePending}>
            Cancel
          </button>
        </div>
        {renameError && <div style={{ color: '#dc2626', fontSize: 13 }}>{renameError}</div>}
      </form>
    )
  }

  const actionPending = deletePending || visibilityPending
  const error = deleteError ?? visibilityError

  const sharingDisabledNote = cfg.isPublicProjectSharingEnabled
    ? ''
    : ', though all project sharing is currently disabled'
  const publicDescription = `Project is publicly editable by any logged-in user${sharingDisabledNote}`
  const sharedDescription = `Project is shared with specific users${sharingDisabledNote}`

  return (
    <>
      <div>
        <div>
          <Link href={`/${username}/${encodeURIComponent(name)}/` as Route}>{name}</Link>
          {isPublic && (
            <>
              {' '}
              <span role='img' aria-label={publicDescription} title={publicDescription} style={{ cursor: 'default' }}>
                🌐
              </span>
            </>
          )}
          {isShared && (
            <>
              {' '}
              <span role='img' aria-label={sharedDescription} title={sharedDescription} style={{ cursor: 'default' }}>
                👥
              </span>
            </>
          )}
        </div>
        <ShowProjectDates createdAt={createdAt} lastAccessed={lastAccessed} />
      </div>
      <div className='actions'>
        <MenuTrigger>
          <Button style={{ padding: 5, fontSize: 20 }}>⚙️</Button>
          <Popover className='dropdown-popover' placement='end top' offset={4}>
            <Menu>
              {(cfg.isPublicProjectSharingEnabled || isPublic) && (
                <MenuItem
                  onAction={() => {
                    if (
                      isPublic &&
                      !confirm(
                        `Revoke public access to "${name}"? (Users who are currently accessing the project may retain access until they disconnect.)`,
                      )
                    ) {
                      return
                    }
                    startTransition(() => visibilityAction({ projectId, isPublic: !isPublic }))
                  }}
                  isDisabled={actionPending}
                >
                  {isPublic ? 'Make private' : 'Make public'}
                </MenuItem>
              )}
              {(cfg.isPublicProjectSharingEnabled || isShared) && (
                <MenuLinkItem href={`/${username}/${encodeURIComponent(name)}/share`}>Sharing</MenuLinkItem>
              )}
              {canPublish && (
                <MenuLinkItem href={`/${username}/${encodeURIComponent(name)}/publish`}>Publish</MenuLinkItem>
              )}
              <MenuItem onAction={() => setRenaming(true)} isDisabled={actionPending}>
                Rename
              </MenuItem>
              <MenuItem href={`/${username}/${encodeURIComponent(name)}/download`}>Download</MenuItem>
              <MenuItem
                onAction={() => {
                  if (!confirm(`Delete project "${name}"? Project files will be kept.`)) return
                  startTransition(() => deleteAction({ projectId }))
                }}
                isDisabled={actionPending}
              >
                Delete
              </MenuItem>
            </Menu>
          </Popover>
        </MenuTrigger>
      </div>
      {error && <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div>}
    </>
  )
}
