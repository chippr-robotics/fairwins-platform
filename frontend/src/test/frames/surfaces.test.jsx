/** Spec 126 US3 — no surface offers the action again once part of it may have taken effect. */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import PurchaseProgressView from '../../components/ui/PurchaseProgressView'
import TransactionProgress from '../../components/fairwins/TransactionProgress'
import DoneSheet from '../../components/custody/createflow/DoneSheet'
import NetworksSheet from '../../components/custody/createflow/NetworksSheet'
import { GroupPayOutcomes } from '../../components/wallet/GroupPaySummary'
import { buildWagerVm } from '../../components/fairwins/wagerVm'
import { statusLabelFor } from '../../components/custody/createflow/createFlowModel'
import { deploymentReducer } from '../../lib/custody/vaultDeployment'
import { checkReads } from './bridgeHarness'
import { PARTIAL } from '../fixtures/frameTransactions'

const noop = () => {}

describe('retry controls', () => {
  it('purchase progress drops Retry', () => {
    const steps = [{ id: 'pay', label: 'Pay', state: 'failed', failureReason: 'could not tell' }]
    const { rerender } = render(<PurchaseProgressView steps={steps} status="failed" onRetry={noop} />)
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    rerender(<PurchaseProgressView steps={steps} status="failed" onRetry={noop} incompleteOutcome />)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    // Where a later step failed and "continue anyway" is offered, Retry is still not.
    rerender(
      <PurchaseProgressView steps={steps} status="failed" onRetry={noop} incompleteOutcome canContinueAnyway onContinueAnyway={noop} />,
    )
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('creation progress drops Try Again and the "failed" heading', () => {
    render(<TransactionProgress currentStep="create" error="could not tell" onRetry={noop} onCancel={noop} incompleteOutcome />)
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull()
    expect(screen.queryByText('Transaction Failed')).toBeNull()
  })

  it('a vault network row drops Retry and is not called failed', () => {
    const state = deploymentReducer({}, { type: 'failed', chainId: 137, reason: 'could not tell', incomplete: true })
    expect(statusLabelFor(state[137])).toBe('Check this transaction')
    render(
      <NetworksSheet
        selected={[137]}
        eligible={[137]}
        byChain={state}
        started
        onRetry={noop}
        onToggle={noop}
        onDeploy={noop}
        onBack={noop}
        onDone={noop}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('could not tell')
  })

  it('wager row money actions are disabled and carry the sentence', () => {
    const vm = buildWagerVm(
      { id: '7', creator: '0xa', participants: ['0xa'], computedStatus: 'resolved', winner: '0xa' },
      {
        account: '0xa',
        incompleteById: { 7: 'could not tell' },
        onRefund: vi.fn(),
        actionNeededByWagerId: { 7: 'refund' },
        getStatusClass: () => '',
        getStatusLabel: () => '',
        getTimeRemaining: () => '',
        formatDate: () => '',
        canResolve: () => false,
        canAccept: () => false,
        isCreatorOfPending: () => false,
        isDecrypting: () => false,
      },
    )
    const refund = vm.actions.find((a) => a.key === 'refund')
    expect(refund).toMatchObject({ disabled: true, error: 'could not tell' })
  })

  it('a group payment names what to check', () => {
    render(
      <GroupPayOutcomes
        outcomes={[{ id: '1', address: '0xabc', amount: '1', status: 'uncertain' }]}
        summary={{ total: 1, uncertain: 1 }}
      />,
    )
    expect(screen.getByTestId('group-pay-summary')).toHaveTextContent('1 to check')
    expect(screen.getByTestId('group-pay-outcome')).toHaveTextContent('Check before sending again')
  })
})

describe('bridge origin evidence', () => {
  it('a surviving deposit in a partly failed frame transaction is a deposit', async () => {
    await expect(checkReads({ ...PARTIAL.receipt, status: 0, type: 6 }, { deposit: true })).resolves.toMatchObject({
      sourceReverted: false,
      depositIndexed: true,
    })
  })

  it('without one it reads reverted, and any other type stays reverted whatever it logged', async () => {
    await expect(checkReads({ status: 0, type: 6, logs: [] })).resolves.toMatchObject({ sourceReverted: true })
    await expect(checkReads({ status: 0, type: 2 }, { deposit: true })).resolves.toMatchObject({
      sourceReverted: true,
      depositIndexed: false,
    })
  })
})

describe('the vault creation summary (spec 126)', () => {
  const summary = (incomplete) => {
    let state = deploymentReducer({}, { type: 'deployed', chainId: 137 })
    state = deploymentReducer(state, { type: 'rules-failed', chainId: 137, reason: 'could not tell', incomplete })
    render(<DoneSheet selected={[137]} byChain={state} onClose={noop} />)
    return screen.getByRole('list', { name: 'Still pending' })
  }

  it('does not say rules are not installed after an incomplete install', () => {
    expect(summary(true)).toHaveTextContent('Rules on Polygon: could not tell')
    expect(document.body.textContent).not.toMatch(/not installed/)
  })

  it('still says so for an ordinary failure', () => {
    expect(summary(false)).toHaveTextContent('Rules on Polygon are not installed yet — could not tell.')
  })

  it('does not say a network did not deploy, or offer a retry, after an incomplete deploy', () => {
    const entry = (incomplete) => ({ 137: { status: 'failed', reason: 'could not tell', incomplete } })
    const { rerender } = render(<DoneSheet selected={[137]} byChain={entry(true)} onClose={noop} />)
    expect(screen.getByRole('list', { name: 'Still pending' })).toHaveTextContent('Polygon: could not tell')
    expect(document.body.textContent).not.toMatch(/did not deploy|retry/)
    rerender(<DoneSheet selected={[137]} byChain={entry(false)} onClose={noop} />)
    expect(document.body.textContent).toMatch(/did not deploy — could not tell/)
  })
})
