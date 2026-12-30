import { getOAuthConfig, requireAdmin } from '@/lib/server/auth'
import { getConfig } from '@/lib/server/config'

import { AccessControl } from './AccessControl'
import { InviteLinks } from './InviteLinks'
import { OAuthConfig } from './OAuthConfig'
import { UserManagement } from './UserManagement'

export const instant = false
export default async function AdminAccounts() {
  await requireAdmin()
  const config = getConfig()
  const oauthConfig = getOAuthConfig()

  return (
    <div className='admin-page'>
      <h1>Accounts</h1>
      <h2>GitHub</h2>
      <p style={{ fontSize: '0.9rem', color: '#666', marginBottom: 12 }}>
        Allow visitors to create accounts and sign in with their GitHub credentials.
      </p>
      <OAuthConfig oauthConfigPromise={oauthConfig} baseUrl={config.baseUrl} />
      <AccessControl />
      <InviteLinks baseUrl={config.baseUrl} />
      <UserManagement />
    </div>
  )
}
