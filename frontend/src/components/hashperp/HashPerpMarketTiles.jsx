import PropTypes from 'prop-types'
import { HASH_PERP_BLOCK_TIME_MS } from '../../config/hashPerp'
import { formatBlocksDuration, min, sideScale, unitLabel } from '../../lib/hashperp/math'
import { coin, percent, units } from './display'

function Tile({ label, value, note }) {
  return (
    <div className="hp-tile">
      <dt>{label}</dt>
      <dd>
        <span className="hp-tile-value">{value}</span>
        {note && <span className="hp-tile-note">{note}</span>}
      </dd>
    </div>
  )
}
Tile.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.node.isRequired, note: PropTypes.node }

export default function HashPerpMarketTiles({ market, params, symbol }) {
  const unit = unitLabel(params.unitHashrate)
  const per = `per ${unit} per day`
  const { longOpenInterest: long, shortOpenInterest: short, fundingRate } = market
  const matched = min(long, short)
  const share = (side, other) => (side === 0n ? '—' : percent(sideScale(side, other)))
  const funding =
    long === 0n || short === 0n
      ? 'Nothing moves while one side is empty'
      : fundingRate > 0n
        ? 'Longs pay shorts'
        : fundingRate < 0n
          ? 'Shorts pay longs'
          : 'No funding either way'
  const stale = market.ready ? '' : 'Last index, not current. '
  return (
    <dl className="hp-tiles">
      <Tile label={market.ready ? 'Index' : 'Last index'} value={coin(market.index, symbol)} note={`${stale}${per}`} />
      <Tile label="Mark" value={coin(market.mark, symbol)} note={per} />
      <Tile
        label="Funding rate"
        value={percent(fundingRate)}
        note={`${funding}, every ${params.fundingIntervalBlocks.toLocaleString('en-US')} blocks (${formatBlocksDuration(params.fundingIntervalBlocks, HASH_PERP_BLOCK_TIME_MS)})`}
      />
      <Tile
        label="Open interest"
        value={`Long ${units(long)} · Short ${units(short)}`}
        note={`${units(matched)} ${unit} matched: ${share(long, short)} of longs and ${share(short, long)} of shorts carry exposure`}
      />
      <Tile
        label="Readings"
        value={`${market.readings} / ${params.windowReadings}`}
        note={market.ready ? 'Index ready' : `No index: needs ${params.minReadings} readings`}
      />
      <Tile
        label="Notice"
        value={`${params.noticeBlocks.toLocaleString('en-US')} blocks`}
        note={formatBlocksDuration(params.noticeBlocks, HASH_PERP_BLOCK_TIME_MS)}
      />
    </dl>
  )
}
HashPerpMarketTiles.propTypes = {
  market: PropTypes.object.isRequired,
  params: PropTypes.object.isRequired,
  symbol: PropTypes.string.isRequired,
}
