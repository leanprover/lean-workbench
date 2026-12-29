'use client'

import { inviteUrl } from '@leanprover/workbench-shared'
import { useRouter } from 'next/navigation'
import { startTransition, useState, useSyncExternalStore } from 'react'

import { useServerAction } from '@/lib/client/util'
import { deactivateInviteLink } from '@/lib/server/adminActions'
import type { InviteCodeWithCreator } from '@/lib/server/util'

const SUBSCRIBE_NO_OP = () => () => {}

export function InviteLinkRow({ invite, baseUrl }: { invite: InviteCodeWithCreator; baseUrl: string }) {
  const router = useRouter()
  const [copied, setCopied] = useState(false)
  const [deactivateError, deactivateAction, deactivatePending] = useServerAction(deactivateInviteLink, () => router.refresh())
  const isClient = useSyncExternalStore(
    SUBSCRIBE_NO_OP,
    () => true,
    () => false,
  )

  const usesText = `${invite.usedCount} / ${invite.maxUses ?? '∞'} uses`
  const expiryText = invite.expiresAt
    ? `expires ${
        isClient
          ? `${invite.expiresAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
          : ''
      }`
    : 'never expires'
  const createdText = `created by ${invite.createdBy.name}`

  const url = inviteUrl(baseUrl, invite.code)

  function handleCopy() {
    void navigator.clipboard.writeText(url).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <li>
      <div>
        <div title={url}>
          <code>{url}</code>
        </div>
        <div className='subinfo'>
          {usesText} | {expiryText} | {createdText}
        </div>
      </div>
      <div className='actions'>
        <button type='button' onClick={handleCopy}>
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <button
          type='button'
          className='delete'
          disabled={deactivatePending}
          onClick={() => startTransition(() => deactivateAction({ code: invite.code }))}
        >
          Deactivate
        </button>
      </div>
      {deactivateError && <div style={{ color: '#dc2626', fontSize: 13 }}>{deactivateError}</div>}
    </li>
  )
}
