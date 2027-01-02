/**
 * The one answer to "may this key open a Bitcoin wallet here?", and the three places that ask it. The
 * tenant's feature alone is not the answer: the wallet works wherever a Bitcoin gateway is configured.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ bitcoin: true }))
vi.mock('../../config/tenant', async (original) => {
  const actual = await original()
  return { ...actual, isFeatureEnabled: (id) => (id === 'bitcoin' ? h.bitcoin : actual.isFeatureEnabled(id)) }
})
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'ios', isPluginAvailable: () => true } }))

import { nativeCapability, NATIVE_CAPABILITIES, __resetRuntimeForTests } from '../../lib/native/runtime'
import { opensBitcoin } from '../../lib/passkey/bitcoinUse'
import { offeredKeyUses } from '../../lib/passkey/keyUses'

const GATEWAY = 'https://gateway.example'
afterEach(() => { vi.unstubAllEnvs(); __resetRuntimeForTests() })

describe('a Bitcoin wallet is named', () => {
  it.each([
    ['with the feature and a gateway', true, GATEWAY, '', true],
    ['with the feature, no gateway', true, '', '', true],
    ['with a Bitcoin gateway only', false, GATEWAY, '', true],
    ['with the shared gateway only', false, '', GATEWAY, true],
    ['not with neither', false, '', '', false],
    ['not with blank settings', false, ' ', ' ', false],
  ])('%s', (_when, feature, own, shared, named) => {
    h.bitcoin = feature
    vi.stubEnv('VITE_BITCOIN_GATEWAY_URL', own)
    vi.stubEnv('VITE_RELAYER_URL', shared)
    expect(opensBitcoin()).toBe(named)
    expect(offeredKeyUses().bitcoin).toBe(named)
    __resetRuntimeForTests()
    const { reason } = nativeCapability(NATIVE_CAPABILITIES.PASSKEY_PRF, { nav: {} })
    expect(reason).toContain(`cannot unlock ${named ? 'Bitcoin, private wagers' : 'private wagers'} or encrypted data yet.`)
  })
})

it('no other file asks the tenant about Bitcoin', () => {
  const sources = import.meta.glob(['../../**/*.{js,jsx}', '!../../test/**', '!../../**/__tests__/**'], { query: '?raw', import: 'default', eager: true })
  const asking = Object.keys(sources).filter((file) => /isFeatureEnabled\(\s*['"`]bitcoin['"`]/.test(sources[file]))
  expect(asking.map((file) => file.split('/').pop())).toEqual(['bitcoinUse.js'])
})
