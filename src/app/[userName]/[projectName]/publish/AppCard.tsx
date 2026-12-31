'use client'

import { ErrorBox } from '@/app/components/ErrorBox'
import { TrackedCommandForm } from '@/app/components/TrackedCommandForm'

import { startAppBuilding } from './actions'

interface AppCardProps {
  userName: string
  projectName: string
  displayName: string
  /** What the manifest declares, or why its entry for the app cannot be used. */
  detail: { description: string } | { error: string }
  /** Where the app is opened from on the workbench origin. */
  openUrl: string
  /** Shell command that builds the app, if it declares one. */
  buildCommand: string | undefined
  trackingKey: string
}

export function AppCard({
  userName,
  projectName,
  displayName,
  detail,
  openUrl,
  buildCommand,
  trackingKey,
}: AppCardProps) {
  const broken = 'error' in detail

  return (
    <section className='publish-card'>
      <h3>{displayName}</h3>
      {broken ? (
        <ErrorBox>{detail.error}</ErrorBox>
      ) : (
        <>
          <p className='publish-card-detail'>{detail.description}</p>
          <p>
            <a href={openUrl}>Open</a>
          </p>
        </>
      )}

      {buildCommand ? (
        <TrackedCommandForm
          streamCommandKey={trackingKey}
          scope='user'
          title='Build'
          resumeTTY='running'
          trackedCommandAction={startAppBuilding}
        >
          <input type='hidden' name='userName' value={userName} />
          <input type='hidden' name='projectName' value={projectName} />
          <p>
            Runs <code>{buildCommand}</code> from the project root, in a sandbox like your editor&apos;s terminal. When
            it succeeds, open copies of the app reconnect to a fresh Lean server on reload.
          </p>
        </TrackedCommandForm>
      ) : (
        !broken && (
          <p className='empty'>
            Add a <code>build</code> command to the app&apos;s entry in the manifest to build the app from here.
          </p>
        )
      )}
    </section>
  )
}
