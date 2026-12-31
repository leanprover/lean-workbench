import { io } from 'next/cache'

import { requireAdmin } from '@/lib/server/auth'
import { listActiveInviteCodes } from '@/lib/server/util'

import { InviteLinkRow } from './InviteLinkRow'
import { NewInviteLinkForm } from './NewInviteLinkForm'

export async function InviteLinks({ baseUrl }: { baseUrl: string }) {
  await io()
  await requireAdmin()
  const invites = await listActiveInviteCodes()

  return (
    <section>
      <h2>Invitation links</h2>
      <p style={{ fontSize: '0.9rem', color: '#666', marginBottom: 12 }}>
        Generate links through which visitors can create accounts.
      </p>
      {invites.length === 0 ? (
        <p className='empty'>No active links.</p>
      ) : (
        <ul className='action-list'>
          {invites.map(invite => (
            <InviteLinkRow key={invite.code} invite={invite} baseUrl={baseUrl} />
          ))}
        </ul>
      )}
      <NewInviteLinkForm />
    </section>
  )
}
