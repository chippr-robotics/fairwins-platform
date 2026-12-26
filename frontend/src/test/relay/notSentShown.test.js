/**
 * B-054: these surfaces replace an unknown error with a generic sentence. A "cancelled" or a
 * "did not go through" error carries its own, and each handler that lets one through must let the
 * other through too.
 */
import { describe, it, expect } from 'vitest'
import myMarkets from '../../components/fairwins/MyMarketsModal.jsx?raw'
import acceptance from '../../components/fairwins/MarketAcceptanceModal.jsx?raw'

describe('a request that did not go through is shown in its own words', () => {
  it.each([
    ['MyMarketsModal', myMarkets, 6],
    ['MarketAcceptanceModal', acceptance, 2],
  ])('%s', (_name, source, handlers) => {
    expect(source.match(/if \(err\?\.cancelled \|\| err\?\.notSent\) \{/g)).toHaveLength(handlers)
    expect(source).not.toMatch(/if \(err\?\.cancelled\) \{/)
  })
})
