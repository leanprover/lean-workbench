import fs from 'node:fs/promises'
import path from 'node:path'

import { forbidden } from 'next/navigation'

import { resolvePerspective } from '@/lib/server/perspective'

/** Queried by Nginx to authorize a request on a perspective origin.
 * A 200 carries, in `X-App-Dir`, the directory from which Nginx serves the request's path;
 * any other code makes Nginx refuse the request.
 *
 * See `nginx-view.conf.template` for the calling configuration. */
export async function GET() {
  const perspective = await resolvePerspective()
  if (!perspective) forbidden()
  const { projectDir, config } = perspective

  // The project is the owner's to write, so `dir` may be a symlink leading out of it.
  // Nginx refuses symlinks below the directory returned here.
  const realProjectDir = await fs.realpath(projectDir)
  const appDir = path.join(realProjectDir, config.dir)
  // A missing directory passes through, for Nginx to answer 404.
  const realAppDir = await fs.realpath(appDir).catch(() => appDir)
  if (realAppDir !== realProjectDir && !realAppDir.startsWith(realProjectDir + path.sep)) forbidden()
  return new Response(null, { status: 200, headers: { 'X-App-Dir': realAppDir } })
}
