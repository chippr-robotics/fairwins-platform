/**
 * B-041: the wallet provider's reading of an unasked passkey, and saved codes dropping their key
 * when this browser starts using another seed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, renderHook, act, waitFor } from '@testing-library/react'

const ACCOUNT = '0x1234567890123456789012345678901234567890'
const h = vi.hoisted(() => ({ resolveMasterSeed: vi.fn() }))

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
vi.mock('../../lib/passkey/encryption', () => ({ resolveMasterSeed: h.resolveMasterSeed }))

import { WalletProvider } from '../../contexts/WalletContext.jsx'
import { WalletContext } from '../../contexts/WalletContext.js'
import { useWallet } from '../../hooks/useWalletManagement'
import { useOpenChallengeCodeVault } from '../../hooks/useOpenChallengeCodeVault'
import { announceSeedChange } from '../../lib/passkey/seedChange'
import { rememberCredential } from '../../lib/passkey/credentials'

beforeEach(() => {
  localStorage.clear()
  h.resolveMasterSeed.mockReset().mockResolvedValue(new Uint8Array(32).fill(3))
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
    expect(h.resolveMasterSeed).toHaveBeenCalledTimes(1)
    announceSeedChange()
    await act(async () => { await result.current.recoverCodes() })
    expect(h.resolveMasterSeed).toHaveBeenCalledTimes(2)
  })
})
