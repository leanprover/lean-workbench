import 'server-only'

import z from 'zod'

import { sealHmac, unsealHmac } from '@/lib/server/crypto'

/**
 * @module
 * # Signed directory tokens
 *
 * A signed directory token is a stateless capability granting read-only access
 * to all files under a given root directory.
 *
 * Tokens can be used to authenticate previews of project files (e.g. HTML builds)
 * in sandboxed opaque-origin iframes:
 * browsers intentionally omit SameSite cookies in sub-resource requests there.
 */

/** How soon after being minted will the token expire. */
const TTL_MS = 6 * 60 * 60 * 1000

const zSignedDir = z.object({
  rootDir: z.string(),
  expiry: z.number(),
})

/** Mint a token granting read access to files under {@link rootDir} for {@link TTL_MS}. */
export function mintSignedDirToken(rootDir: string): string {
  // Three dot-separated parts (base64url.digits.hex). No `/` ever appears in the token.
  const payload: z.infer<typeof zSignedDir> = { rootDir, expiry: Date.now() + TTL_MS }
  return sealHmac('signed-dir', payload)
}

/** Return the root directory that {@link token} grants access to,
 * or `null` if the token is invalid or expired. */
export function verifySignedDirToken(sealed: string): string | null {
  const payload = zSignedDir.safeParse(unsealHmac('signed-dir', sealed))
  if (!payload.success) return null
  const { rootDir, expiry } = payload.data
  if (expiry <= Date.now()) return null
  return rootDir
}

/** URL at which Nginx serves {@link relPath}, a path relative to {@link token}'s root. */
export function signedDirFileUrl(token: string, relPath: string): string {
  return `/_file/${token}/${relPath.split('/').map(encodeURIComponent).join('/')}`
}
