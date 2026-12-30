import { io } from 'next/cache'

import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'

import { AllowlistEditor } from './AllowlistEditor'
import { RegistrationModeControl } from './RegistrationModeControl'

export async function AccessControl() {
  await io()
  const mode = getConfig().registrationMode
  const allowed =
    mode === 'restricted' ? await getDb().allowedGitHubUser.findMany({ orderBy: { githubUsername: 'asc' } }) : []
  return (
    <>
      <section>
        <h3>Access control</h3>
        <RegistrationModeControl initialMode={mode} />
        {mode === 'restricted' && (
          <section>
            <h4>Allowed users</h4>
            <p style={{ fontSize: '0.9rem', color: '#666', marginBottom: 12 }}>GitHub usernames allowed to register.</p>
            <AllowlistEditor users={allowed.map(u => u.githubUsername)} />
          </section>
        )}
      </section>
    </>
  )
}
