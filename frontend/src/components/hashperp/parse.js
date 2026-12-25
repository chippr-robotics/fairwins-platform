import { parseUnits } from '../../lib/evm/units'

/** A typed amount as an 18-decimal bigint, or null when it is not a positive, exact number. */
export function parseAmount(input) {
  const text = String(input).trim()
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return null
  try {
    const value = parseUnits(text, 18)
    return value > 0n ? value : null
  } catch {
    return null
  }
}
