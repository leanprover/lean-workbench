'use client'

import { faGithub } from '@fortawesome/free-brands-svg-icons'
import { faGears, faKey } from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@leanprover/workbench-shared'
import { useSearchParams } from 'next/navigation'
import { startTransition } from 'react'
import { Button, Disclosure, DisclosurePanel } from 'react-aria-components'

import { githubSignin } from '@/lib/client/auth'
import { useServerAction, useThrowToBoundary } from '@/lib/client/util'
import { useConfigCtx } from '@/lib/contexts'
import { loginDevUser, loginWithPassword } from '@/lib/server/actions'

export function SignInOptions() {
  const cfg = useConfigCtx()
  const { throwToBoundary } = useThrowToBoundary()
  const [devLoginError, devLoginAction, devLoginPending] = useServerAction(loginDevUser, () => window.location.reload())
  const [passwordLoginError, passwordLoginAction, passwordLoginPending] = useServerAction(loginWithPassword, () =>
    window.location.reload(),
  )
  const searchParams = useSearchParams()
  const prefilledUsername = searchParams.get('username')?.trim() || undefined

  const isPending = devLoginPending || passwordLoginPending
  const error = devLoginError ?? passwordLoginError

  return (
    <div className='sign-in-options'>
      {cfg.hasGitHubAuth && (
        <Button className='login-link' onClick={() => githubSignin().catch(throwToBoundary)}>
          <FontAwesomeIcon icon={faGithub} /> Sign in via GitHub
        </Button>
      )}
      <Disclosure defaultExpanded={Boolean(prefilledUsername)} className='password-signin'>
        <Button slot='trigger' className='login-link'>
          <FontAwesomeIcon icon={faKey} /> Sign in with password
        </Button>
        <DisclosurePanel>
          <form
            action={passwordLoginAction}
            // Prevent form reset without resorting to fully-controlled components:
            // https://github.com/react/react/issues/29034#issuecomment-2873390387
            onSubmit={event => {
              event.preventDefault()
              startTransition(() => passwordLoginAction(new FormData(event.currentTarget)))
            }}
          >
            <label>
              Username
              <input
                type='text'
                name='username'
                autoComplete='username'
                defaultValue={prefilledUsername}
                required
                disabled={isPending}
              />
            </label>
            <label>
              Password
              <input
                type='password'
                name='password'
                autoComplete='current-password'
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={MAX_PASSWORD_LENGTH}
                required
                disabled={isPending}
              />
            </label>
            <Button className='primary' isPending={passwordLoginPending} type='submit'>
              Sign in
            </Button>
          </form>
        </DisclosurePanel>
      </Disclosure>
      {cfg.isDevMode && (
        <form action={devLoginAction} className='num-button'>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto min-content' }}>
            <Button className='login-link' type='submit' isPending={devLoginPending}>
              <FontAwesomeIcon icon={faGears} /> Dev Login
            </Button>
            <input type='number' name='n' defaultValue={1} min={1} max={10000} required />
          </div>
        </form>
      )}
      {error && <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div>}
    </div>
  )
}
