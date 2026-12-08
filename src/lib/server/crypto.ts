import 'server-only'

import crypto from 'node:crypto'

import { getConfig } from '@/lib/server/config'

function secret(): string {
  const secret = getConfig().authSessionSecret
  if (!secret) throw new Error('authSessionSecret is not set')
  return secret
}

function hmac(domain: string, payload: string): string {
  return crypto.createHmac('sha256', secret()).update(domain).update(':').update(payload).digest('base64url')
}

/** Creates a sealed package containing the payload and a HMAC ensuring that the server created the payload.
The output is a string containing only base64url characters `[A-Za-z0-9_-]` and one period `.` */
export function sealHmac(domain: string, payload: unknown) {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${encodedPayload}.${hmac(domain, encodedPayload)}`
}

/** Returns the payload from a sealed package if the HMAC attests that the server created the payload, null otherwise.
If `payload` is a JSON object, `unsealHmac(domain, sealHmac(domain, payload))` is a copy of that object. */
export function unsealHmac(domain: string, token: string): unknown {
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [payload, sig] = parts as [string, string]
  const expected = hmac(domain, payload)
  const sigBuf = Buffer.from(sig)
  const expectedBuf = Buffer.from(expected)
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null
  }
  // We are relying on the hmac verification for confidence that this JSON parse will succeed
  return JSON.parse(Buffer.from(payload, 'base64url').toString())
}
