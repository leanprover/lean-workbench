import { redirect } from 'next/navigation'

import { AppLayout } from '@/app/components/AppLayout'
import { getUserSession } from '@/lib/server/auth'
import { getConfig } from '@/lib/server/config'
import { getDb } from '@/lib/server/db'

import { WelcomeContents } from './WelcomeContents'

export const instant = false
export default async function WelcomePage() {
  const auth = await getUserSession()
  if (!auth) redirect('/')
  if (auth.user.confirmedAt) redirect(`/${auth.user.name}`)

  const onboardingFlow = getConfig().onboarding
  if (!onboardingFlow) {
    await getDb().user.update({
      where: { id: auth.user.id },
      data: { confirmedAt: new Date() },
    })
    redirect(`/${auth.user.name}`)
  }

  return (
    <AppLayout
      title='Welcome to Lean Workbench'
      suspend
      breadcrumbs={
        <>
          <span className='sep'>/</span>
          <span className='breadcrumb last'>Welcome</span>
        </>
      }
    >
      <WelcomeContents userId={auth.user.id} onboardingFlow={onboardingFlow} />
    </AppLayout>
  )
}
