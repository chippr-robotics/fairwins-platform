/** Display helpers for the Hashprice view. `null` stays "—"; nothing here rounds what is sent. */
import { formatUnits } from '../../lib/evm/units'
import { formatUnitsForDisplay } from '../../lib/format/amount'
import { abs, positionStatus } from '../../lib/hashperp/math'

export function coin(wei, symbol) {
  const text = formatUnitsForDisplay(wei, 18, { maxFractionDigits: 6 })
  return text == null ? '—' : `${text} ${symbol}`
}

export function units(size) {
  return formatUnitsForDisplay(size, 18, { maxFractionDigits: 4 }) ?? '—'
}

/** An 18-decimal ratio as a percentage with four decimals, unsigned. */
export function percent(wad) {
  if (wad == null) return '—'
  const v = abs(wad) / 10n ** 12n // ten-thousandths of a percent
  if (v === 0n) return wad === 0n ? '0%' : '< 0.0001%'
  const fraction = (v % 10_000n).toString().padStart(4, '0').replace(/0+$/, '')
  return `${v / 10_000n}${fraction ? `.${fraction}` : ''}%`
}

/** A typed decimal as 18-decimal wei text for an input, never rounded. */
export function inputValue(wei) {
  return formatUnits(wei, 18).replace(/\.0$/, '')
}

export function statusText(position, blockNumber) {
  const s = positionStatus(position, blockNumber)
  if (s.state === 'pending') {
    return s.due ? 'Waiting out notice · over, opens at the next call' : `Waiting out notice · opens at block ${s.fromBlock}`
  }
  if (s.state === 'closing') {
    return s.due ? 'Closing · due, closes at the next call' : `Closing · closes from block ${s.fromBlock}`
  }
  return 'Active'
}
