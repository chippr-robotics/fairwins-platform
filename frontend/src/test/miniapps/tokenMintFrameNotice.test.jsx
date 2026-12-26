/**
 * Spec 126 — the Token Mint package catches any `wait()` rejection and then toasts "created
 * on-chain". The notification bar holds one line, so the host's warning must survive that toast.
 *
 * The host may not import a package's files (`packageBoundary.test.js`), so `Package` below makes
 * the package's own sequence of host calls, against the real host provider and the real
 * notification bar. The first test reads the frozen source so the copy cannot drift from it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const state = vi.hoisted(() => ({ receipt: null }))

vi.mock('react-router-dom', () => ({ useNavigate: () => () => {} }))
const wallet = { chainId: 137, isConnected: true, loginMethod: 'injected', signer: {}, openConnectModal: () => {} }
vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => wallet }))
const effective = { address: '0x1111111111111111111111111111111111111111', connectedAddress: null, chainId: null }
vi.mock('../../hooks/useEffectiveAccount', () => ({ useEffectiveAccount: () => effective }))
const active = { isVault: false, isLegacy: false, submit: async () => ({ kind: 'sent', txHash: '0xdead' }) }
vi.mock('../../hooks/useActiveAccount', () => ({ useActiveAccount: () => active }))
const provider = { waitForTransaction: async () => state.receipt }
vi.mock('../../utils/rpcProvider', () => ({ getReadProvider: () => provider }))
const screening = { screenOne: async () => 'clear' }
vi.mock('../../hooks/useAddressScreening', () => ({ useAddressScreening: () => screening }))
vi.mock('../../data/ledger/sources/miniAppSource', () => ({
  captureMiniAppTxSubmitted: () => 'entry',
  captureMiniAppLog: () => 'entry',
  captureMiniAppStateChange: () => 'entry',
}))
vi.mock('../../lib/chains/publicClient', async () => {
  const { PARTIAL: partial } = await import('../fixtures/frameTransactions')
  return {
    getPublicClient: () => ({
      getTransactionReceipt: async () => partial.receipt,
      getTransaction: async () => partial.transaction,
    }),
  }
})

import { MiniAppHostProvider, useMiniAppHost } from '../../lib/miniapps/hostContext'
import { UIProvider } from '../../contexts/UIContext.jsx'
import NotificationSystem from '../../components/ui/NotificationSystem'

/** `useTokenFactory.runCreate`, then the wizard's toast. */
function Package() {
  const host = useMiniAppHost()
  const [done, setDone] = useState(false)
  const create = async () => {
    const result = await host.wallet.submit({ to: '0x2222222222222222222222222222222222222222', chainId: 137 })
    try {
      await result.wait()
    } catch {
      // the package reports success here
    }
    host.toast.show('ACME created on-chain', 'success')
    setDone(true)
  }
  return (
    <button type="button" onClick={create}>
      {done ? 'done' : 'create'}
    </button>
  )
}

async function createToken() {
  render(
    <UIProvider>
      <MiniAppHostProvider appId="token-mint">
        <Package />
      </MiniAppHostProvider>
      <NotificationSystem />
    </UIProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'create' }))
  await screen.findByRole('button', { name: 'done' })
}

describe('the host warning outlives the package’s success toast (spec 126)', () => {
  beforeEach(() => {
    state.receipt = null
  })

  it('copies what the frozen package still does', () => {
    const read = (file) => readFileSync(resolve(__dirname, '../../../miniapps/token-mint/src', file), 'utf8')
    expect(read('useTokenFactory.js')).toMatch(/await result\.wait\(\)\s*\} catch \{[^}]*setStatus\('success'\)/)
    expect(read('CreateTokenWizard.jsx')).toContain('created on-chain`, \'success\')')
  })

  it('leaves the member with the warning, until they dismiss it', async () => {
    state.receipt = { type: 6, status: 0, hash: '0xdead' }
    await createToken()
    const bar = screen.getByRole('alert')
    expect(bar).toHaveTextContent('Part of this transaction went through.')
    expect(screen.queryByText('ACME created on-chain')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close notification' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the package toast as before for a confirmed creation', async () => {
    state.receipt = { type: 2, status: 1, hash: '0xdead', logs: [] }
    await createToken()
    expect(screen.getByRole('alert')).toHaveTextContent('ACME created on-chain')
  })

})
