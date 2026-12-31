import { type ReactNode } from 'react'

import { AppLayout } from '@/app/components/AppLayout'

export default function InviteLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <AppLayout
      mainClass='login'
      breadcrumbs={
        <>
          <span className='sep'>/</span>
          <span className='breadcrumb last'>Invitation</span>
        </>
      }
    >
      {children}
    </AppLayout>
  )
}
