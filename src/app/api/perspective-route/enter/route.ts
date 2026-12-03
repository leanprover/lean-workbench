import { type NextRequest } from 'next/server'

import { redeemPerspectiveToken, requestPerspectiveId } from '@/lib/server/perspective'

/** Admits a viewer to a perspective origin, as its `/_auth?token=<token>`.
 * Trades the token minted by the workbench for the origin's own cookie,
 * then redirects to the app, leaving the token out of the address bar.
 *
 * See `nginx-view.conf.template` for the calling configuration. */
export async function GET(req: NextRequest) {
  const cookie = redeemPerspectiveToken(await requestPerspectiveId(), req.nextUrl.searchParams.get('token') ?? '')
  if (!cookie) {
    return new Response('This link has expired or was already used. Open the app again from the workbench.', {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
  return new Response(null, { status: 303, headers: { Location: '/', 'Set-Cookie': cookie } })
}
