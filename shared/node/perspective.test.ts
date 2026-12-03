import { describe, expect, it } from 'vitest'

import { PerspectiveTokens, signPerspectiveCookie, verifyPerspectiveCookie } from './perspective.ts'

const SECRET = 'a'.repeat(64)
const id = '6f1c2a4e-0b7d-4c3e-9a51-2d8e7f6b1c09'
const grant = { perspectiveId: id, sessionId: 's1' }

describe('PerspectiveTokens', () => {
  it('redeems a token once', () => {
    const tokens = new PerspectiveTokens()
    const token = tokens.mint(grant)
    expect(tokens.redeem(id, token)).toEqual(grant)
    expect(tokens.redeem(id, token)).toBeNull()
  })

  it('refuses a token on another perspective, and uses it up', () => {
    const tokens = new PerspectiveTokens()
    const token = tokens.mint(grant)
    expect(tokens.redeem('another', token)).toBeNull()
    expect(tokens.redeem(id, token)).toBeNull()
  })

  it('refuses an expired token', () => {
    const tokens = new PerspectiveTokens()
    const token = tokens.mint(grant, 0)
    expect(tokens.redeem(id, token, 30_000)).toBeNull()
  })

  it('refuses an unknown token', () => {
    expect(new PerspectiveTokens().redeem(id, 'nonsense')).toBeNull()
  })
})

describe('perspective cookies', () => {
  const cookie = signPerspectiveCookie(SECRET, grant, 1000)

  it('verify on their own perspective before expiry', () => {
    expect(verifyPerspectiveCookie(SECRET, id, cookie, 999)).toEqual(grant)
  })

  it('are refused after expiry', () => {
    expect(verifyPerspectiveCookie(SECRET, id, cookie, 1000)).toBeNull()
  })

  it('are refused on another perspective', () => {
    expect(verifyPerspectiveCookie(SECRET, 'another', cookie, 0)).toBeNull()
  })

  it('are refused when tampered with or signed with another secret', () => {
    const [payload, sig] = cookie.split('.')
    const forged = Buffer.from(JSON.stringify({ ...grant, sessionId: 's2', exp: 1000 })).toString('base64url')
    expect(verifyPerspectiveCookie(SECRET, id, `${forged}.${sig}`, 0)).toBeNull()
    expect(verifyPerspectiveCookie(SECRET, id, `${payload}.${sig}x`, 0)).toBeNull()
    expect(verifyPerspectiveCookie(SECRET, id, signPerspectiveCookie('b'.repeat(64), grant, 1000), 0)).toBeNull()
    expect(verifyPerspectiveCookie(SECRET, id, 'garbage', 0)).toBeNull()
  })
})
