import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  HASH_PERP_CREATE2,
  hashPerpAvailable,
  hashPerpChainId,
  hashPerpChainIds,
  predictHashPerpAddress,
} from '../../config/hashPerp'
import { getContractAddressForChain } from '../../config/contracts'
import { NETWORKS, cohortChainIds } from '../../config/networks'

afterEach(() => vi.unstubAllEnvs())

describe('HashPerp CREATE2 record', () => {
  it('derives the Mordor deployment and the draft ETC address from the recorded inputs', () => {
    expect(predictHashPerpAddress(63)).toBe('0x78F8f9de398516f1381DDefBFC367297Cc6FC737')
    expect(predictHashPerpAddress(61)).toBe('0xebcDCca3B04e0F1c36639EE6878b2d9BDdDC2c68')
    expect(predictHashPerpAddress(137)).toBeNull()
  })

  it('agrees with every configured market address', () => {
    for (const id of Object.keys(NETWORKS).map(Number)) {
      const configured = getContractAddressForChain('hashPerp', id)
      if (configured && HASH_PERP_CREATE2.initCodeHash[id]) {
        expect(configured.toLowerCase()).toBe(predictHashPerpAddress(id).toLowerCase())
      } else {
        // A market configured without a recorded derivation must not slip through.
        expect(configured || '').toBe('')
      }
    }
  })
})

describe('HashPerp availability is per build cohort', () => {
  it('offers only cohort chains with the market deployed', () => {
    const expected = cohortChainIds().filter((id) => getContractAddressForChain('hashPerp', id))
    expect(hashPerpChainIds()).toEqual(expected)
    expect(hashPerpChainId()).toBe(expected[0] ?? null)
    expect(hashPerpAvailable()).toBe(expected.length > 0)
    // Never ETC mainnet before something is deployed there.
    expect(hashPerpChainIds()).not.toContain(61)
    for (const id of hashPerpChainIds()) expect(NETWORKS[id].isTestnet).toBe(NETWORKS[cohortChainIds()[0]].isTestnet)
  })
})
