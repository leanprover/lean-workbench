import crypto from 'node:crypto'

import z from 'zod'

/**
 * @module
 * # Perspective origins
 *
 * A perspective is a project as seen by one user
 * (the `ProjectPerspective` table).
 * Each perspective has its own origin, whose subdomain is its id,
 * so that front ends served from different projects, or to different viewers,
 * share no browser state.
 *
 * A viewer enters a perspective with a single-use {@link PerspectiveTokens} token
 * minted by the workbench, which the perspective origin trades
 * for a {@link signPerspectiveCookie} cookie of its own.
 */

/** Admission to a perspective origin, through one workbench login session. */
export interface PerspectiveGrant {
  perspectiveId: string
  /** The viewer's workbench session; the grant lapses when it does. */
  sessionId: string
}

function hmac(secret: string, purpose: string, payload: string): Buffer {
  return crypto.createHmac('sha256', secret).update(`${purpose}:${payload}`).digest()
}

/** How long a token may wait to be redeemed. */
const TOKEN_TTL_MS = 30_000

/** Single-use tokens that carry a {@link PerspectiveGrant} from the workbench origin to a perspective origin.
 *
 * Held in memory: a token lost to a restart only means following the link again. */
export class PerspectiveTokens {
  private pending = new Map<string, { grant: PerspectiveGrant; expiresAt: number }>()

  /** A token redeemable once, on the origin of `grant.perspectiveId`, for `grant`. */
  mint(grant: PerspectiveGrant, now = Date.now()): string {
    for (const [token, entry] of this.pending) if (entry.expiresAt <= now) this.pending.delete(token)
    const token = crypto.randomBytes(32).toString('base64url')
    this.pending.set(token, { grant, expiresAt: now + TOKEN_TTL_MS })
    return token
  }

  /** The grant `token` carries, if it was minted for `perspectiveId` and is unexpired and unused.
   * Any attempt uses the token up. */
  redeem(perspectiveId: string, token: string, now = Date.now()): PerspectiveGrant | null {
    const entry = this.pending.get(token)
    this.pending.delete(token)
    if (!entry || entry.expiresAt <= now || entry.grant.perspectiveId !== perspectiveId) return null
    return entry.grant
  }
}

const zCookiePayload = z.object({
  perspectiveId: z.string(),
  sessionId: z.string(),
  exp: z.number(),
})

/** The value of the cookie that authorizes `grant` on its perspective's origin until `expiresAt`. */
export function signPerspectiveCookie(secret: string, grant: PerspectiveGrant, expiresAt: number): string {
  const payload = Buffer.from(JSON.stringify({ ...grant, exp: expiresAt })).toString('base64url')
  return `${payload}.${hmac(secret, 'perspective-cookie', payload).toString('base64url')}`
}

/** The grant a {@link signPerspectiveCookie} cookie carries,
 * if it is authentic, unexpired, and for the perspective `perspectiveId`. */
export function verifyPerspectiveCookie(
  secret: string,
  perspectiveId: string,
  cookie: string,
  now = Date.now(),
): PerspectiveGrant | null {
  const [payload, sig, ...rest] = cookie.split('.')
  if (!payload || !sig || rest.length) return null
  const expected = hmac(secret, 'perspective-cookie', payload)
  const supplied = Buffer.from(sig, 'base64url')
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null
  // The signature is ours, so the payload is well-formed JSON of this shape unless the secret leaked.
  const { exp, ...grant } = zCookiePayload.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()))
  if (exp <= now) return null
  // A cookie set on one perspective's origin must not work on another's.
  return grant.perspectiveId === perspectiveId ? grant : null
}
