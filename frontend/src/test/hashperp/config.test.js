import { describe, it, expect, afterEach, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import {
  HASH_PERP_CREATE2,
  hashPerpAvailable,
  hashPerpAvailableFor,
  hashPerpChainId,
  hashPerpChainIdFor,
  hashPerpChainIds,
  predictHashPerpAddress,
} from '../../config/hashPerp'
import { getContractAddressForChain } from '../../config/contracts'
import { NETWORKS, cohortChainIds } from '../../config/networks'
import { useHashPerpChainId } from '../../hooks/useHashPerpChainId'

const walletChain = vi.hoisted(() => ({ current: undefined }))
vi.mock('../../hooks/useWalletChainId', () => ({ useWalletChainId: () => walletChain.current }))

afterEach(() => {
  vi.unstubAllEnvs()
  walletChain.current = undefined
})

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

describe('HashPerp follows the network the wallet is on', () => {
  it('shows a testnet market in a mainnet build only to a wallet that is on that testnet', () => {
    vi.stubEnv('VITE_NETWORK_ID', '137')
    // The mainnet cohort has no market recorded: Ethereum Classic is still a prediction.
    expect(cohortChainIds()).not.toContain(63)
    expect(hashPerpChainId()).toBeNull()
    expect(hashPerpAvailable()).toBe(false)

    expect(hashPerpChainIdFor(63)).toBe(63)
    expect(hashPerpAvailableFor(63)).toBe(true)
    for (const elsewhere of [137, 1, 61, undefined, null, 'not-a-chain', 999999]) {
      expect(hashPerpChainIdFor(elsewhere)).toBeNull()
      expect(hashPerpAvailableFor(elsewhere)).toBe(false)
    }
  })

  it('never follows a wallet onto a network with no market recorded', () => {
    vi.stubEnv('VITE_NETWORK_ID', '137')
    for (const id of Object.keys(NETWORKS).map(Number)) {
      const shown = hashPerpChainIdFor(id)
      if (shown != null) expect(getContractAddressForChain('hashPerp', shown)).toBeTruthy()
      if (!getContractAddressForChain('hashPerp', id)) expect(shown).toBe(hashPerpChainId())
    }
  })

  it('keeps the cohort market for a testnet build while the wallet is on a network without one', () => {
    // The suite's own build is a testnet one, with the market on Mordor.
    expect(hashPerpChainId()).toBe(63)
    for (const active of [63, 80002, 137, 61, undefined]) expect(hashPerpChainIdFor(active)).toBe(63)
  })

  it('does not follow a wallet onto a network the app does not let a member select', () => {
    vi.stubEnv('VITE_NETWORK_ID', '137')
    const hidden = Object.values(NETWORKS).filter((n) => !n.selectable && getContractAddressForChain('hashPerp', n.chainId))
    for (const n of hidden) expect(hashPerpChainIdFor(n.chainId)).toBeNull()
  })
})

describe('useHashPerpChainId', () => {
  it('answers from the network the wallet is on', () => {
    vi.stubEnv('VITE_NETWORK_ID', '137')
    walletChain.current = 137
    const { result, rerender } = renderHook(() => useHashPerpChainId())
    expect(result.current).toBeNull()
    // The member switches to Mordor in the Network tab.
    walletChain.current = 63
    rerender()
    expect(result.current).toBe(63)
    walletChain.current = 137
    rerender()
    expect(result.current).toBeNull()
  })
})
