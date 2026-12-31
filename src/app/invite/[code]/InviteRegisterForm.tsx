'use client'

import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@leanprover/workbench-shared'
import { startTransition } from 'react'
import { Button } from 'react-aria-components'

import { useServerAction } from '@/lib/client/util'

import { registerWithInvite } from './actions'

export function InviteRegisterForm({ code, invitedBy }: { code: string; invitedBy: string }) {
  const [error, action, pending] = useServerAction(registerWithInvite, ({ username }) => {
    // Full navigation ensures client-side session state initializes cleanly after signup.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/${username}`)
  })

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <p>You have been invited by {invitedBy}.</p>
      <form
        // Prevent form clearing without resorting to fully-controlled components:
        // https://github.com/react/react/issues/29034#issuecomment-2873390387
        onSubmit={event => {
          event.preventDefault()
          startTransition(() => action(new FormData(event.currentTarget)))
        }}
        style={{ display: 'grid', gap: 10, textAlign: 'left' }}
      >
        <input type='hidden' name='code' value={code} />
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          Username
          <input type='text' name='username' autoComplete='username' required maxLength={63} disabled={pending} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          Display name (optional)
          <input type='text' name='displayName' autoComplete='name' maxLength={256} disabled={pending} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          Password
          <input
            type='password'
            name='password'
            autoComplete='new-password'
            minLength={MIN_PASSWORD_LENGTH}
            maxLength={MAX_PASSWORD_LENGTH}
            required
            disabled={pending}
          />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          Confirm password
          <input
            type='password'
            name='confirmPassword'
            autoComplete='new-password'
            minLength={MIN_PASSWORD_LENGTH}
            maxLength={MAX_PASSWORD_LENGTH}
            required
            disabled={pending}
          />
        </label>
        <Button type='submit' className='primary' isPending={pending} style={{ marginTop: 4 }}>
          {pending ? 'Creating...' : 'Create account'}
        </Button>
        {error && <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div>}
      </form>
    </div>
  )
}
