/** Mordor's parameter set (hash_perp deployments/mordor.json) and a market in a steady state. */
const E18 = 10n ** 18n

export const PARAMS = {
  eraLength: 2_000_000n,
  unitHashrate: 1000n,
  noticeBlocks: 300n,
  readingBlocks: 10n,
  windowReadings: 15n,
  minReadings: 3n,
  fundingIntervalBlocks: 6600n,
  initialMarginRatio: (15n * E18) / 10n,
  maintenanceMarginRatio: (85n * E18) / 100n,
  closeoutMarginRatio: E18 / 4n,
  liquidationPenaltyRatio: E18 / 20n,
  premiumScale: E18 / 10n,
  fundingK: E18 / 8n,
  fundingCap: E18 / 100n,
  minNotional: E18 / 50n,
  maxOpenInterest: 1000n * E18,
  executionBounty: E18 / 1000n,
  readingBounty: 20_000_000_000_000n,
}

export const MARKET = {
  blockNumber: 18_000_000n,
  index: E18 / 2n,
  mark: E18 / 2n,
  fundingRate: 0n,
  readings: 15n,
  ready: true,
  longOpenInterest: 10n * E18,
  shortOpenInterest: 4n * E18,
  longPending: 0n,
  shortPending: 0n,
  requestPrice: E18 / 1000n,
  queuedRequests: 0n,
  dueRequests: 0n,
}

export const MAX_REQUEST_PRICE = E18 / 500n
export const MIN_SIZE = 10n ** 12n
export const OWNER = '0x1111111111111111111111111111111111111111'
export const ACCOUNT = '0x2222222222222222222222222222222222222222'
export const FACTORY = '0x3333333333333333333333333333333333333333'
export { E18 }
