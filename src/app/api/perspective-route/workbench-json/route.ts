import path from 'node:path'

import { bwrapProjectDir } from '@leanprover/workbench-shared'
import { forbidden } from 'next/navigation'

import { resolvePerspective } from '@/lib/server/perspective'

/** A perspective origin's `/_workbench.json`:
 * what an app's page needs to know about the Lean server behind it.
 *
 * See `nginx-view.conf.template` for the calling configuration. */
export async function GET() {
  const perspective = await resolvePerspective()
  if (!perspective) forbidden()
  const { project, config } = perspective
  // Where `lake serve` sees its working directory.
  const rootUri = `file://${path.posix.join(bwrapProjectDir(project.name), config.lakeRoot).replace(/\/$/, '')}`
  return Response.json({ rootUri }, { headers: { 'Cache-Control': 'no-store' } })
}
