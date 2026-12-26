/**
 * Trade's views: which ones exist, which one a link opens, and that each gate drops only its own tab.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const mockPerpsGateway = vi.hoisted(() => ({ current: 'https://perps.example' }))
vi.mock('../../config/perps', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, perpsGatewayUrl: () => mockPerpsGateway.current }
})

const mockSwap = vi.hoisted(() => ({ enabled: true }))
const mockHashprice = vi.hoisted(() => ({ available: false, enabled: true, chain: 63, mounts: 0 }))
vi.mock('../../hooks/useHashPerpChainId', () => ({
  useHashPerpChainId: () => (mockHashprice.available ? mockHashprice.chain : null),
}))
vi.mock('../../config/tenant', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    isFeatureEnabled: (id) => {
      if (id === 'hashperp') return mockHashprice.enabled
      return id === 'swap' ? mockSwap.enabled : actual.isFeatureEnabled(id)
    },
  }
})
vi.mock('../../components/hashperp/HashPerpView', async () => {
  const { useState } = await import('react')
  return {
    default: function HashPerpViewStub() {
      // Counts mounts, not renders: the state initializer runs once per mounted instance.
      useState(() => (mockHashprice.mounts += 1))
      return <div data-testid="hashprice-view">hashprice</div>
    },
  }
})

vi.mock('../../components/fairwins/TradePanel', () => ({
  default: () => <div data-testid="trade-panel">swap form</div>,
}))
vi.mock('../../components/perps/PerpsView', () => ({
  default: () => <div data-testid="perps-view">perps</div>,
}))
vi.mock('../../components/wallet/WrapView', () => ({
  default: () => <div data-testid="wrap-view">wrap form</div>,
}))

vi.mock('../../components/wallet/BridgePanel', () => ({
  default: () => <div data-testid="bridge-panel">bridge form</div>,
}))

import TradeSection from '../../components/fairwins/TradeSection'
import { TRADE_BRIDGE_PATH, TRADE_WRAP_PATH } from '../../config/appNav'

function renderTrade(path = '/wallet?tab=trade') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TradeSection />
    </MemoryRouter>,
  )
}

beforeEach(() => {
  mockPerpsGateway.current = 'https://perps.example'
  mockHashprice.available = false
  mockHashprice.chain = 63
  mockHashprice.mounts = 0
  mockHashprice.enabled = true
  mockSwap.enabled = true
})

describe('Wrap is a view of the Trade section', () => {
  it('does not displace the swap flow: Swap is still the default view', () => {
    renderTrade()
    expect(screen.getByTestId('trade-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('wrap-view')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Swap' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Swap', 'Wrap', 'Bridge', 'Perps'])
  })

  it('opens by click and returns to the swap flow', async () => {
    renderTrade()
    await userEvent.click(screen.getByRole('tab', { name: 'Wrap' }))
    expect(screen.getByTestId('wrap-view')).toBeInTheDocument()
    expect(screen.queryByTestId('trade-panel')).toBeNull()

    await userEvent.click(screen.getByRole('tab', { name: 'Swap' }))
    expect(screen.getByTestId('trade-panel')).toBeInTheDocument()
  })

  it('opens from a direct link at the path the nav model publishes', () => {
    expect(TRADE_WRAP_PATH).toBe('/wallet?tab=trade&view=wrap')
    renderTrade(TRADE_WRAP_PATH)
    expect(screen.getByTestId('wrap-view')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Wrap' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Wrap' })).toBeInTheDocument()
  })

  it('keeps the Perps gating: no gateway means no Perps tab, Wrap survives', () => {
    mockPerpsGateway.current = ''
    renderTrade()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Swap', 'Wrap', 'Bridge'])
    expect(screen.getByTestId('trade-panel')).toBeInTheDocument()
  })

  it('still renders Perps at ?view=perps when the gateway is configured', () => {
    renderTrade('/wallet?tab=trade&view=perps')
    expect(screen.getByTestId('perps-view')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Perps' })).toHaveAttribute('aria-selected', 'true')
  })
})

describe('the Hashprice view of the Trade section (spec 124)', () => {
  const names = () => screen.getAllByRole('tab').map((t) => t.textContent)

  it('adds its tab where the market exists and renders at ?view=hashprice', () => {
    mockHashprice.available = true
    renderTrade('/wallet?tab=trade&view=hashprice')
    expect(names()).toEqual(['Swap', 'Wrap', 'Bridge', 'Perps', 'Hashprice'])
    expect(screen.getByRole('tabpanel', { name: 'Hashprice' })).toHaveAttribute('data-attention', 'trade-hashprice')
    expect(screen.getByTestId('hashprice-view')).toBeInTheDocument()
  })

  it('is absent without a deployed market, and a saved link falls back to Swap', () => {
    renderTrade('/wallet?tab=trade&view=hashprice')
    expect(names()).toEqual(['Swap', 'Wrap', 'Bridge', 'Perps'])
    expect(screen.getByTestId('trade-panel')).toBeInTheDocument()
  })

  it('starts the view again when the market network changes, so a typed ticket does not carry over', async () => {
    mockHashprice.available = true
    renderTrade('/wallet?tab=trade&view=hashprice')
    const mountedOnce = mockHashprice.mounts
    expect(mountedOnce).toBeGreaterThan(0)
    // Any re-render on the same network keeps the instance.
    await userEvent.click(screen.getByRole('tab', { name: 'Hashprice' }))
    expect(mockHashprice.mounts).toBe(mountedOnce)
    // The wallet moves to another network that has a market.
    mockHashprice.chain = 61
    await userEvent.click(screen.getByRole('tab', { name: 'Hashprice' }))
    expect(mockHashprice.mounts).toBeGreaterThan(mountedOnce)
  })

  it('is absent when the tenant has not enabled the feature', () => {
    mockHashprice.available = true
    mockHashprice.enabled = false
    renderTrade()
    expect(names()).toEqual(['Swap', 'Wrap', 'Bridge', 'Perps'])
  })
})

describe('Bridge in Trade (spec 127)', () => {
  it('opens from its published path and names its panel', () => {
    renderTrade(TRADE_BRIDGE_PATH)
    expect(screen.getByRole('tabpanel', { name: 'Bridge' })).toHaveAttribute('data-attention', 'trade-bridge')
    expect(screen.getByTestId('bridge-panel')).toBeInTheDocument()
  })

  it('stays, with Wrap, for a tenant without Swap, and Trade opens on the first view left', () => {
    mockSwap.enabled = false
    mockPerpsGateway.current = ''
    renderTrade('/wallet?tab=trade&view=swap')
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Wrap', 'Bridge'])
    expect(screen.queryByTestId('trade-panel')).toBeNull()
    expect(screen.getByTestId('wrap-view')).toBeInTheDocument()
  })
})
