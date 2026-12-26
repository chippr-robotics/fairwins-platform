/**
 * TradeSection — the Trade tab's views: Swap | Wrap | Bridge | Perps | Hashprice.
 *
 * The view derives from `?view=`, so each is a direct link. An unknown value falls back to the first
 * view on offer.
 *
 * Wrap and Bridge are always here. Bridge explains per asset what it cannot do, and its in-progress
 * list has to stay reachable whatever else is switched off. Swap is a tenant feature (`swap`). Perps
 * needs a configured gateway. Hashprice (spec 124) needs the tenant feature `hashperp` and a market
 * recorded on the wallet's network or the build's own cohort.
 */
import { useSearchParams } from 'react-router-dom'
import TradePanel from './TradePanel'
import PerpsView from '../perps/PerpsView'
import WrapView from '../wallet/WrapView'
import BridgePanel from '../wallet/BridgePanel'
import { perpsGatewayUrl } from '../../config/perps'
import HashPerpView from '../hashperp/HashPerpView'
import { useHashPerpChainId } from '../../hooks/useHashPerpChainId'
import { isFeatureEnabled } from '../../config/tenant'

export default function TradeSection() {
  const [searchParams, setSearchParams] = useSearchParams()
  const perpsPossible = perpsGatewayUrl() !== ''
  const hashpriceChainId = useHashPerpChainId()
  const hashpricePossible = isFeatureEnabled('hashperp') && hashpriceChainId != null

  const TABS = [
    ...(isFeatureEnabled('swap') ? [{ id: 'swap', label: 'Swap' }] : []),
    { id: 'wrap', label: 'Wrap' },
    { id: 'bridge', label: 'Bridge' },
    ...(perpsPossible ? [{ id: 'perps', label: 'Perps' }] : []),
    ...(hashpricePossible ? [{ id: 'hashprice', label: 'Hashprice' }] : []),
  ]
  const requested = searchParams.get('view')
  const view = TABS.some((t) => t.id === requested) ? requested : TABS[0].id

  const setView = (next) => {
    const params = new URLSearchParams(searchParams)
    if (next === TABS[0].id) params.delete('view')
    else params.set('view', next)
    setSearchParams(params, { replace: true })
  }

  return (
    <div className="trade-section-root">
      <div className="section-tabs" role="tablist" aria-label="Trade sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={view === t.id}
            className={`section-tab ${view === t.id ? 'active' : ''}`}
            onClick={() => setView(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {view === 'swap' && (
        <div role="tabpanel" aria-label="Swap" data-attention="trade-swap">
          <TradePanel />
        </div>
      )}
      {view === 'wrap' && (
        <div role="tabpanel" aria-label="Wrap" className="form-column" data-attention="trade-wrap">
          <WrapView />
        </div>
      )}
      {view === 'bridge' && (
        <div role="tabpanel" aria-label="Bridge" className="form-column" data-attention="trade-bridge">
          <BridgePanel />
        </div>
      )}
      {view === 'perps' && (
        <div role="tabpanel" aria-label="Perps" data-attention="trade-perps">
          <PerpsView />
        </div>
      )}
      {view === 'hashprice' && (
        <div role="tabpanel" aria-label="Hashprice" data-attention="trade-hashprice">
          {/* Keyed by network: a size and margin typed for one market never carry to another. */}
          <HashPerpView key={hashpriceChainId} />
        </div>
      )}
    </div>
  )
}
