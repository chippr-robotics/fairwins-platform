/**
 * Links to the places Payments and Trade replaced (spec 127). `/wagers` is on printed cards and in
 * bookmarks, and shared challenges carry their four words in the query, so a redirect has to bring
 * the whole query and the router state with it.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import { LegacyTransferRedirect, WagersRedirect } from '../../components/nav/LegacyMoneyRedirects'
import { TRADE_BRIDGE_PATH, TRADE_WRAP_PATH, WAGERS_PATH, pathForNavItem, payAssetPath } from '../../config/appNav'

function Probe() {
  const { pathname, search, state } = useLocation()
  return <span data-testid="loc" data-state={JSON.stringify(state)}>{`${pathname}${search}`}</span>
}

const open = (entry) => render(
  <MemoryRouter initialEntries={[entry]}>
    <Routes>
      <Route path="/app" element={<Probe />} />
      <Route path="/wagers" element={<WagersRedirect />} />
      <Route path="/wallet" element={<LegacyTransferRedirect><Probe /></LegacyTransferRedirect>} />
    </Routes>
  </MemoryRouter>,
)
const landed = () => screen.getByTestId('loc').textContent

describe('old money links', () => {
  it.each([
    ['/wallet?tab=paytransfer', '/app?mode=pay'],
    ['/wallet?tab=paytransfer&view=transfer', '/app?mode=pay'],
    ['/wallet?tab=paytransfer&view=nonsense', '/app?mode=pay'],
    ['/wallet?tab=paytransfer&view=wagers', WAGERS_PATH],
    ['/wallet?tab=paytransfer&view=bridge', TRADE_BRIDGE_PATH],
    ['/wallet?tab=paytransfer&view=wrap', TRADE_WRAP_PATH],
    ['/wallet?tab=paytransfer&chain=137&token=USDC', '/app?mode=pay&chain=137&token=USDC'],
    ['/wallet?tab=paytransfer&view=wagers&oc=take&code=river%20tiger', '/app?mode=wager&oc=take&code=river+tiger'],
    ['/wagers', WAGERS_PATH],
    ['/wagers?oc=take&code=river%20tiger', '/app?mode=wager&oc=take&code=river+tiger'],
  ])('%s opens %s', (from, to) => {
    open(from)
    expect(landed()).toBe(to)
  })

  it('leaves every other section alone', () => {
    open('/wallet?tab=trade&view=perps')
    expect(landed()).toBe('/wallet?tab=trade&view=perps')
  })

  it('carries the wager a notice asked for', () => {
    open({ pathname: '/wagers', state: { openWagerId: '42' } })
    expect(screen.getByTestId('loc')).toHaveAttribute('data-state', JSON.stringify({ openWagerId: '42' }))
  })
})

describe('the published paths', () => {
  it('address the modes of Payments', () => {
    expect(WAGERS_PATH).toBe('/app?mode=wager')
    expect(pathForNavItem('wagers')).toBe(WAGERS_PATH)
    expect(payAssetPath('bitcoin', 'BTC')).toBe('/app?mode=pay&chain=bitcoin&token=BTC')
  })
})
