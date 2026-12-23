'use client'

import Link from 'next/link'
import { startTransition } from 'react'
import { Button } from 'react-aria-components'
import type z from 'zod'

import { useReloadSession } from '@/lib/client/auth'
import { useServerAction } from '@/lib/client/util'
import { type ServerConfig, type zMarkupText } from '@/lib/server/config'

import { abandonUser, confirmUser } from './actions'

export function WelcomeContents({
  userId,
  onboardingFlow,
}: {
  userId: string
  onboardingFlow: NonNullable<ServerConfig['onboarding']>
}) {
  const reloadSession = useReloadSession()

  const [submitError, submitAction, submitPending] = useServerAction(confirmUser, () => reloadSession())
  const [abandonError, abandonAction, abandonPending] = useServerAction(abandonUser, () => {
    // Full-page reloads are the right behavior on logout (see AvatarMenu.tsx)
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign('/')
  })

  const pending = submitPending || abandonPending

  const accept = onboardingFlow.privacy ? (
    onboardingFlow.terms ? (
      <span>
        I accept the{' '}
        <Link href={new URL(onboardingFlow.terms)} target='_blank'>
          Terms of Use
        </Link>{' '}
        and{' '}
        <Link href={new URL(onboardingFlow.privacy)} target='_blank'>
          Privacy Policy
        </Link>
        .
      </span>
    ) : (
      <span>
        I accept the{' '}
        <Link href={new URL(onboardingFlow.privacy)} target='_blank'>
          Privacy Policy
        </Link>
        .
      </span>
    )
  ) : onboardingFlow.terms ? (
    <span>
      I accept the{' '}
      <Link href={new URL(onboardingFlow.terms)} target='_blank'>
        Terms of Use
      </Link>
      .
    </span>
  ) : null

  return (
    <>
      {onboardingFlow.message.map((markup, i) => (
        <p key={i}>
          <Markup markup={markup} />
        </p>
      ))}
      <form action={submitAction}>
        <input type='hidden' value={userId} name='userId' />
        {accept && (
          <label className='checkField'>
            <input type='checkbox' name='accepted' required />
            {accept}
          </label>
        )}
        <div className='buttonRow'>
          <Button type='submit' className='primary' isPending={pending}>
            Continue
          </Button>
          <Button isPending={pending} onClick={() => startTransition(() => abandonAction(userId))}>
            Cancel
          </Button>
        </div>
      </form>
      {submitError && <div style={{ color: '#dc2626', fontSize: 13 }}>{submitError}</div>}
      {abandonError && <div style={{ color: '#dc2626', fontSize: 13 }}>{abandonError}</div>}
    </>
  )
}

function Markup({ markup }: { markup: z.infer<typeof zMarkupText> }) {
  if (typeof markup === 'string') return markup
  if (markup.type === 'link') return <Link href={new URL(markup.href)}>{markup.text}</Link>
  return markup.contents.map((child, i) => <Markup key={i} markup={child} />)
}
