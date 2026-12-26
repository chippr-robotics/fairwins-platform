import { useState, useCallback, useEffect, useRef } from 'react'
import { useChainTokens } from '../../hooks/useChainTokens'
import { usePolymarketTopMarkets } from '../../hooks/usePolymarketSearch'
import './PolymarketTickerCrawler.css'

/**
 * One row of top Polymarket markets that the member scrolls sideways.
 * Clicking a single-market entry opens the Open Oracle Challenge flow with that
 * market pre-selected (onSelectMarket). Entries backed by an event with several
 * sub-markets (e.g. a race with many candidates) don't select directly — they
 * open a small panel above the ticker listing the sub-markets so the user can
 * pick the exact one.
 *
 * The row never moves by itself: every entry is a button, and a moving button is
 * hard to press, above all on a phone where there is no hover to pause it.
 * Self-gates on chain capability — renders nothing on networks without
 * Polymarket support.
 */
function PolymarketTickerCrawler({ onSelectMarket, limit = 12 }) {
  const { capabilities } = useChainTokens()
  const polymarketSidebetsEnabled = Boolean(capabilities?.polymarketSidebets)
  const { results } = usePolymarketTopMarkets({ limit })
  // Which event's sub-market panel is open (null = none). Only one at a time.
  const [openEventId, setOpenEventId] = useState(null)
  const rootRef = useRef(null)

  // Dismiss the sub-market panel on outside click or Escape.
  useEffect(() => {
    if (openEventId == null) return undefined
    const onPointerDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpenEventId(null)
    }
    const onKey = (e) => { if (e.key === 'Escape') setOpenEventId(null) }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openEventId])

  const handleSelect = useCallback((market) => {
    setOpenEventId(null)
    onSelectMarket?.(market)
  }, [onSelectMarket])

  if (!polymarketSidebetsEnabled || !results?.length) return null

  const items = results
    .map((event) => {
      const markets = Array.isArray(event?.markets) ? event.markets : []
      const title = event?.title || markets[0]?.question || markets[0]?.label
      if (!markets.length || !title) return null
      return { id: event.id, title, markets }
    })
    .filter(Boolean)

  if (!items.length) return null

  const openItem = items.find((item) => item.id === openEventId) || null

  const renderEntry = (item) => {
    const isGroup = item.markets.length > 1

    if (!isGroup) {
      const market = item.markets[0]
      return (
        <button
          type="button"
          className="pm-ticker-item"
          onClick={() => handleSelect(market)}
        >
          {item.title}
        </button>
      )
    }

    const isOpen = openEventId === item.id
    return (
      <button
        type="button"
        className="pm-ticker-item pm-ticker-item--group"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setOpenEventId((cur) => (cur === item.id ? null : item.id))}
      >
        {item.title}
        <span className="pm-ticker-count" aria-hidden="true">{item.markets.length}</span>
      </button>
    )
  }

  return (
    <div className="pm-ticker-root" ref={rootRef}>
      {/* Sub-market list for the open group — sits above the ticker (outside the
          clipped track) so it can't be masked, with the group title beneath it. */}
      {openItem && (
        <div className="pm-ticker-submarkets" role="menu" aria-label={`${openItem.title} markets`}>
          <ul className="pm-ticker-submarket-list">
            {openItem.markets.map((market) => (
              <li key={market.conditionId}>
                <button
                  type="button"
                  role="menuitem"
                  className="pm-ticker-submarket"
                  onClick={() => handleSelect(market)}
                >
                  {market.label || market.question}
                </button>
              </li>
            ))}
          </ul>
          <p className="pm-ticker-submarkets-title">{openItem.title}</p>
        </div>
      )}

      <section className="pm-ticker" aria-label="Polymarket markets">
        <ul className="pm-ticker-group">
          <li className="pm-ticker-label">Polymarket</li>
          {items.map((item) => (
            <li key={item.id}>{renderEntry(item)}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export default PolymarketTickerCrawler
