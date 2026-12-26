/**
 * Whether a matching ECDSA signature still speaks for an account (spec 126, FR-004).
 *
 * Contract: specs/126-retired-key-verdicts-and-frame-reads/contracts/account-key-verdict.md.
 *
 * ONE definition per rule, imported by every runtime that checks a signature off-chain. It is pure:
 * the caller reads the account's code, on the chain the action is for, and handles a failed read
 * BEFORE this point. A failed read has no class.
 *
 * Its own subpath (`@fairwins/intent-types/account-code`) so nothing that imports the structs picks
 * it up by accident. No dependencies.
 */

const twentyBytes = (b) => b.repeat(20)

const RETIRED = `0xef0101${twentyBytes('11')}`
const CONTRACT = '0x6080604052'

/** A case where the account's own code decides, run with both answers it can give. */
const accountDecides = (id, code) => [
  { id: `${id}, account accepts`, code, codeClass: 'contract', account: 'accepts', expected: 'valid' },
  { id: `${id}, account declines`, code, codeClass: 'contract', account: 'declines', expected: 'invalid' },
]

/**
 * The shared cases (SC-001). EVERY case starts from a correct ECDSA signature by the claimed
 * account's key.
 *
 *   code      what the code read answers; `null` means the read fails
 *   codeClass what `classifyAccountCode` answers; `null` when there is nothing to classify
 *   account   what the account's own `isValidSignature` would answer, if anybody asked
 *   expected  'valid' | 'retired' | 'invalid' | 'unverifiable'
 *
 * A retired account is set to `accepts` on purpose: it must be refused WITHOUT being asked.
 */
export const ACCOUNT_KEY_CASES = Object.freeze(
  [
    { id: 'no code', code: '0x', codeClass: 'none', account: 'declines', expected: 'valid' },
    { id: 'delegated', code: `0xef0100${twentyBytes('22')}`, codeClass: 'delegated', account: 'declines', expected: 'valid' },
    { id: 'retired', code: RETIRED, codeClass: 'retired', account: 'accepts', expected: 'retired' },
    { id: 'retired, upper case', code: `0xEF0101${twentyBytes('AB')}`, codeClass: 'retired', account: 'accepts', expected: 'retired' },
    { id: 'retired, malformed', code: '0xef0101', codeClass: 'retired', account: 'accepts', expected: 'retired' },
    ...accountDecides('delegated, one byte short', `0xef0100${'22'.repeat(19)}`),
    ...accountDecides('delegated, one byte long', `0xef0100${'22'.repeat(21)}`),
    ...accountDecides('other code 0xef', '0xef'),
    ...accountDecides('other code 0xef01', '0xef01'),
    ...accountDecides('other code 0xef0102', `0xef0102${twentyBytes('22')}`),
    ...accountDecides('contract', CONTRACT),
    { id: 'unreadable', code: null, codeClass: null, account: 'accepts', expected: 'unverifiable' },
  ].map(Object.freeze)
)

/** Values that are not an account's code. The rule throws on each; none of them means "no code". */
export const NOT_ACCOUNT_CODE = Object.freeze([undefined, null, '', '0x0', '0xef010', '0xzz', 'ef0101', 0, {}])

const HEX_BYTES_RE = /^0x(?:[0-9a-f]{2})*$/
const RETIRED_PREFIX = '0xef0101'
const DELEGATION_PREFIX = '0xef0100'
/** `0x` + the 3-byte designator + a 20-byte address. */
const DELEGATION_LENGTH = 2 + 2 * 23

/**
 * @param {string} code the account's code as a hex string; `'0x'` for none. A runtime whose client
 *   answers `undefined` for "no code" maps that to `'0x'` at its own call site.
 * @returns {'none'|'delegated'|'retired'|'contract'}
 * @throws {TypeError} for anything that is not hex bytes. A missing value is NOT "no code": a broken
 *   provider would otherwise classify as an ordinary account.
 */
export function classifyAccountCode(code) {
  const hex = typeof code === 'string' ? code.toLowerCase() : ''
  if (!HEX_BYTES_RE.test(hex)) throw new TypeError('account code must be 0x-prefixed hex bytes')
  if (hex === '0x') return 'none'
  if (hex.startsWith(RETIRED_PREFIX)) return 'retired'
  if (hex.length === DELEGATION_LENGTH && hex.startsWith(DELEGATION_PREFIX)) return 'delegated'
  return 'contract'
}
