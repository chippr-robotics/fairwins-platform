/**
 * B-041: the wallet provider's reading of an unasked passkey, and saved codes dropping their key
 * when this browser starts using another seed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, renderHook, act, waitFor } from '@testing-library/react'

const ACCOUNT = '0x1234567890123456789012345678901234567890'
const h = vi.hoisted(() => ({ resolveSavedSeeds: vi.fn() }))

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: ACCOUNT, isConnected: true, connector: { id: 'fairwinsPasskey' }, status: 'connected' }),
  useConnect: () => ({ connect: vi.fn(), connectAsync: vi.fn(), connectors: [{ id: 'fairwinsPasskey' }] }),
  useDisconnect: () => ({ disconnect: vi.fn(), disconnectAsync: vi.fn() }),
  useSwitchChain: () => ({ switchChain: vi.fn(), switchChainAsync: vi.fn() }),
  useWalletClient: () => ({ data: undefined }),
}))
vi.mock('../../hooks/useWalletChainId', () => ({ useWalletChainId: () => 137 }))
vi.mock('../../utils/blockchainService', () => ({ hasRoleOnChain: vi.fn(async () => false) }))
vi.mock('../../components/wallet/ConnectModal', () => ({ default: () => null }))
vi.mock('../../lib/passkey/encryption', () => ({ resolveSavedSeeds: h.resolveSavedSeeds }))

import { WalletProvider } from '../../contexts/WalletContext.jsx'
import { WalletContext } from '../../contexts/WalletContext.js'
import { useWallet } from '../../hooks/useWalletManagement'
import { useOpenChallengeCodeVault } from '../../hooks/useOpenChallengeCodeVault'
import { deriveVaultKeyFromSeed, readEntries } from '../../lib/openChallenge/codeVault'
import { announceSeedChange } from '../../lib/passkey/seedChange'
import { rememberCredential } from '../../lib/passkey/credentials'

const seed = (byte) => new Uint8Array(32).fill(byte)

beforeEach(() => {
  localStorage.clear()
  h.resolveSavedSeeds.mockReset().mockResolvedValue({ seed: seed(3), others: [] })
})

describe('WalletContext encryption capability', () => {
  it.each([[undefined, 'uninitialized'], [false, 'unavailable']])('prfCapable %s ⇒ %s', async (prfCapable, state) => {
    rememberCredential({ credentialId: 'c', address: ACCOUNT, publicKey: { x: '0x1', y: '0x2' }, prfCapable })
    let seen
    const Probe = () => {
      seen = useWallet().accountCapabilities
      return null
    }
    render(<WalletProvider><Probe /></WalletProvider>)
    await waitFor(() => expect(seen.encryption).toBe(state))
  })
})

describe('useOpenChallengeCodeVault', () => {
  it('asks for the seed again after it changed', async () => {
    const wrapper = ({ children }) => (
      <WalletContext.Provider value={{ account: ACCOUNT, loginMethod: 'passkey', chainId: 137 }}>{children}</WalletContext.Provider>
    )
    const { result } = renderHook(() => useOpenChallengeCodeVault(), { wrapper })
    await act(async () => { await result.current.recoverCodes() })
    await act(async () => { await result.current.recoverCodes() })
    expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(1)
    announceSeedChange()
    await act(async () => { await result.current.recoverCodes() })
    expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(2)
  })
  it('after a switch: old codes still open with one prompt, and a new one is locked with the key in use only', async () => {
    const wrapper = ({ children }) => (
      <WalletContext.Provider value={{ account: ACCOUNT, loginMethod: 'passkey', chainId: 137 }}>{children}</WalletContext.Provider>
    )
    const { result } = renderHook(() => useOpenChallengeCodeVault(), { wrapper })
    await act(async () => { await result.current.saveCode({ code: 'old old old old' }) })
    h.resolveSavedSeeds.mockReset().mockResolvedValue({ seed: seed(4), others: [seed(3)] })
    announceSeedChange()

    await act(async () => { await result.current.saveCode({ code: 'new new new new' }) })
    let codes
    await act(async () => { codes = await result.current.recoverCodes() })
    expect(codes.map((c) => c.code).sort()).toEqual(['new new new new', 'old old old old'])
    expect(result.current.someLocked).toBe(false)
    expect(h.resolveSavedSeeds).toHaveBeenCalledTimes(1)
    const read = (byte) => readEntries(ACCOUNT, deriveVaultKeyFromSeed(seed(byte))).map((e) => e.code)
    expect(read(4)).toEqual(['new new new new'])
    expect(read(3)).toEqual(['old old old old'])

    // Without the old key the member is told that something here did not open.
    h.resolveSavedSeeds.mockResolvedValue({ seed: seed(4), others: [] })
    announceSeedChange()
    await act(async () => { codes = await result.current.recoverCodes() })
    expect(codes).toHaveLength(1)
    expect(result.current.someLocked).toBe(true)
  })

  it('does not keep a key that was asked for before a switch', async () => {
    const wrapper = ({ children }) => (
      <WalletContext.Provider value={{ account: ACCOUNT, loginMethod: 'passkey', chainId: 137 }}>{children}</WalletContext.Provider>
    )
    const { result } = renderHook(() => useOpenChallengeCodeVault(), { wrapper })
    h.resolveSavedSeeds.mockImplementationOnce(async () => {
      announceSeedChange()
      return { seed: seed(3), others: [] }
    })
    await act(async () => { await expect(result.current.saveCode({ code: 'a a a a' })).rejects.toThrow(/switched/i) })
    expect(localStorage.getItem(`fairwins.ocCodeVault.${ACCOUNT}`)).toBe(null)
  })
})
