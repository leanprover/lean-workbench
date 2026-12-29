'use client'

import { useTransition } from 'react'
import { Button, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components'

import { useReloadSession } from '@/lib/client/auth'
import { useThrowToBoundary } from '@/lib/client/util'
import { type ActionResponse } from '@/lib/util'

import { clearUserAvatar, setUserAvatarGitHub } from './actions'

export type EditAvatarAction = 'clear' | 'fromGithub'

interface EditAvatarProps {
  action: EditAvatarAction
}

export function EditAvatar({ action }: EditAvatarProps) {
  const [pending, startTransition] = useTransition()
  const reloadSession = useReloadSession()
  const reloadOrErr: (msg: string) => (res: ActionResponse<null>) => Promise<void> = msg => async res => {
    if ('error' in res) {
      alert(`${msg}: ${res.error}`)
    } else {
      await reloadSession()
    }
  }
  const { throwToBoundary } = useThrowToBoundary()

  return (
    <MenuTrigger>
      <Button isPending={pending} style={{ padding: 5, fontSize: 20 }} aria-label='Edit avatar'>
        ✏️
      </Button>
      <Popover className='dropdown-popover' placement='end top' offset={4}>
        <Menu>
          {action === 'clear' && (
            <MenuItem
              onAction={() =>
                startTransition(() =>
                  clearUserAvatar()
                    .then(reloadOrErr('Unexpected error, unable to clear avatar'))
                    .catch(throwToBoundary),
                )
              }
            >
              Clear User Picture
            </MenuItem>
          )}
          {action === 'fromGithub' && (
            <MenuItem
              onAction={() =>
                startTransition(() =>
                  setUserAvatarGitHub().then(reloadOrErr('Could not set avatar')).catch(throwToBoundary),
                )
              }
            >
              Use GitHub User Picture
            </MenuItem>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  )
}
