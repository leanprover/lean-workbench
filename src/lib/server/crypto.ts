import 'server-only'

import crypto from 'node:crypto'

import { getConfig } from '@/lib/server/config'

function secret(): string {
  const secret = getConfig().authSessionSecret
  if (!secret) throw new Error('authSessionSecret is not set')
  return secret
}

export function hmac(domain: string, payload: string): string {
  return crypto
    .createHmac('sha256', secret())
    .update(domain ? `${domain}:${payload}` : payload)
    .digest('base64url')
}

/** Creates an hmac */
export function sealHmac(domain: string, payload: unknown) {
  const buffer = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${buffer}.${hmac(domain, buffer)}`
}

/** Returns payload if validation succeeds, null otherwise.
 * `unsealHmac(domain, sealHmac(domain, payload)) === payload` */
export function unsealHmac(domain: string, token: string): unknown {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [payload, sig] = parts as [string, string]
  const expected = hmac(domain, payload)
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null
  }
  // We are relying on the hmac verification that this JSON parse will succeed
  return JSON.parse(Buffer.from(payload, 'base64url').toString())
}
