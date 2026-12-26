/** Spec 126 US3 — the two recovery panels send once after an incomplete outcome. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { incompleteError, INCOMPLETE_SENTENCE } from '../fixtures/frameTransactions'

const h = vi.hoisted(() => ({ sweep: null }))
const WALLET = '0x1111111111111111111111111111111111111111'
const ACCOUNT = '0x2222222222222222222222222222222222222222'
const walletValue = {
  address: WALLET, account: WALLET, isConnected: true, chainId: 137, loginMethod: 'injected',
  signer: null, provider: null,
}
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => walletValue }))
const book = { findByAddress: () => null, addContact: vi.fn(), updateContact: vi.fn() }
vi.mock('../../hooks/useAddressBook', () => ({ useAddressBook: () => book }))
vi.mock('../../components/ui/AddressInput', () => ({
  default: ({ id, value, onChange, onResolvedChange }) => (
    <input id={id} aria-label="Account" value={value} onChange={(e) => { onChange(e); onResolvedChange(e.target.value) }} />
  ),
}))
vi.mock('../../components/ui/AddressBookButton', () => ({ default: () => null }))
vi.mock('../../components/ui/QRScanner', () => ({ default: () => null }))
vi.mock('../../components/account/CrossChainRecoveryPanel', () => ({ default: () => null }))
vi.mock('../../lib/chains/readContract', async (importOriginal) => ({
  ...(await importOriginal()),
  readContract: async () => true,
}))
const entry = { address: ACCOUNT, kind: 'privateKey', protection: 'passphrase', addedAt: 1 }
vi.mock('../../lib/recovery/legacyKeys', async (importOriginal) => ({
  ...(await importOriginal()),
  legacyKeyVault: () => ({ list: () => [entry], has: () => true, set: vi.fn(), delete: vi.fn() }),
  decryptLegacySecret: async () => 'secret',
  quoteAllAssets: async () => ({
    holdings: [{ asset: { symbol: 'USDC', decimals: 6 }, balance: 1_000_000n }],
    hasNative: true,
    nativeGasReserve: 1n,
  }),
  sweepAllAssets: (...args) => h.sweep(...args),
}))

import RecoverAccountPanel from '../../components/account/RecoverAccountPanel'
import LegacyKeyRecoveryPanel from '../../components/account/LegacyKeyRecoveryPanel'

describe('Recover a passkey account', () => {
  const sendTransaction = vi.fn()
  const createCredential = vi.fn()
  const deps = {
    signer: { sendTransaction },
    provider: {},
    createCredential,
    knownCredentials: () => [],
    detectCapability: async () => ({ available: true }),
  }
  beforeEach(() => {
    sendTransaction.mockReset()
    createCredential.mockReset().mockResolvedValue({ publicKey: { x: `0x${'1'.repeat(64)}`, y: `0x${'2'.repeat(64)}` } })
  })

  const authorize = async (failure) => {
    sendTransaction.mockResolvedValue({ wait: async () => { throw failure } })
    const user = userEvent.setup()
    render(<RecoverAccountPanel deps={deps} defaultOpen />)
    await user.click(screen.getByRole('button', { name: 'Recover an account' }))
    await user.click(screen.getByRole('button', { name: 'Get started' }))
    await user.type(screen.getByLabelText('Account'), ACCOUNT)
    await user.click(screen.getByRole('button', { name: 'Verify ownership' }))
    const button = await screen.findByRole('button', { name: 'Create & authorize new passkey' })
    await user.click(button)
    return { user, button }
  }

  it('makes one passkey and sends once', async () => {
    const { user, button } = await authorize(incompleteError())
    expect(await screen.findByText(INCOMPLETE_SENTENCE)).toBeInTheDocument()
    expect(button).toBeDisabled()
    await user.click(button)
    expect(createCredential).toHaveBeenCalledTimes(1)
    expect(sendTransaction).toHaveBeenCalledTimes(1)
  })

  it('keeps the retry and the text of an ordinary failure', async () => {
    const { user, button } = await authorize(new Error('the node refused it'))
    expect(await screen.findByText('Authorizing the new passkey failed: the node refused it')).toBeInTheDocument()
    expect(button).toBeEnabled()
    await user.click(button)
    await waitFor(() => expect(sendTransaction).toHaveBeenCalledTimes(2))
  })
})

describe('Legacy key recovery, "Transfer all"', () => {
  const sweep = async (status) => {
    h.sweep = vi.fn(async () => [{ asset: { symbol: 'USDC', decimals: 6 }, status, error: status === 'uncertain' ? INCOMPLETE_SENTENCE : 'refused' }])
    const user = userEvent.setup()
    render(<LegacyKeyRecoveryPanel defaultOpen />)
    await user.click(screen.getByRole('button', { name: 'Move funds' }))
    await user.type(screen.getByLabelText('Passphrase'), 'a passphrase')
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await user.type(await screen.findByLabelText('Account'), WALLET)
    await user.click(screen.getByRole('button', { name: 'Check balances' }))
    const button = await screen.findByRole('button', { name: 'Transfer all' })
    await user.click(button)
    return user
  }

  it('sweeps once when a leg may have moved', async () => {
    await sweep('uncertain')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Transfer all' })).toBeNull())
    expect(h.sweep).toHaveBeenCalledTimes(1)
  })

  it('keeps "Transfer all" after an ordinary failed leg', async () => {
    const user = await sweep('failed')
    await user.click(await screen.findByRole('button', { name: 'Transfer all' }))
    await waitFor(() => expect(h.sweep).toHaveBeenCalledTimes(2))
  })
})
