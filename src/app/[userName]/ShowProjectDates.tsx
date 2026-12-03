'use client'

import { formatRecentDate } from '@leanprover/workbench-shared'
import useSWR from 'swr'

export function ShowProjectDates(props: { createdAt: Date; lastAccessed: Date | null }) {
  const { data: now } = useSWR('date-now', () => Date.now(), { refreshInterval: 60_000 })

  // SSR, first hydration
  if (!now) {
    return props.lastAccessed ? (
      <div className='subinfo'>You last accessed…</div>
    ) : (
      <div className='subinfo'>Never accessed</div>
    )
  }

  return props.lastAccessed ? (
    <div
      className='subinfo'
      title={`Last accessed ${props.lastAccessed.toLocaleString()}, created ${props.createdAt.toLocaleString()}`}
    >
      You last accessed {formatRecentDate(props.lastAccessed, now)}
    </div>
  ) : (
    <div className='subinfo' title={`Created ${props.createdAt.toLocaleString()}`}>
      Never accessed, created {formatRecentDate(props.createdAt, now)}
    </div>
  )
}
