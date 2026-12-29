'use client'

import { useRouter } from 'next/navigation'
import { useRef } from 'react'

import { useServerAction } from '@/lib/client/util'
import { createInviteLink } from '@/lib/server/adminActions'

const EXPIRES_AFTER_OPTIONS = [
  { value: '30', label: '30 minutes' },
  { value: '60', label: '1 hour' },
  { value: String(6 * 60), label: '6 hours' },
  { value: String(12 * 60), label: '12 hours' },
  { value: String(24 * 60), label: '1 day' },
  { value: String(7 * 24 * 60), label: '7 days' },
  { value: String(30 * 24 * 60), label: '30 days' },
  { value: '', label: 'Never' },
] as const

const MAX_USES_OPTIONS = [
  { value: '1', label: '1 use' },
  { value: '5', label: '5 uses' },
  { value: '10', label: '10 uses' },
  { value: '25', label: '25 uses' },
  { value: '100', label: '100 uses' },
  { value: '250', label: '250 uses' },
  { value: '', label: 'No limit' },
] as const

export function NewInviteLinkForm() {
  const router = useRouter()
  const formRef = useRef<HTMLFormElement>(null)
  const [createError, createAction, createPending] = useServerAction(createInviteLink, () => {
    formRef.current?.reset()
    router.refresh()
  })

  return (
    <>
      <form ref={formRef} action={createAction} className='invite-create-form'>
        <label>
          Expires after
          <select name='expiresAfter' defaultValue='' className='roomy' disabled={createPending}>
            {EXPIRES_AFTER_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Max number of uses
          <select name='maxUses' defaultValue='' className='roomy' disabled={createPending}>
            {MAX_USES_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <div>
          <button type='submit' className='primary' disabled={createPending}>
            {createPending ? 'Generating...' : 'Generate invitation link'}
          </button>
        </div>
      </form>
      {createError && <div style={{ color: '#dc2626', fontSize: 13, marginTop: 8 }}>{createError}</div>}
    </>
  )
}
