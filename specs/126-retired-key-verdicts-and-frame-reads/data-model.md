# Data model: Retired-key verdicts and frame-transaction reads

Nothing is stored. These are the values passed between parts.

## AccountCodeClass

`'none' | 'delegated' | 'retired' | 'contract'`, from `classifyAccountCode(code)`.

- `code` is a hex string, `'0x'`, or `undefined` (viem's answer for no code).
- Anything else throws. A failed read must be handled before this point; it has no class.
- Comparison ignores letter case. `delegated` needs exactly 23 bytes.

## AccountKeyVerdict (gateway)

`'live' | 'retired' | 'ask-account' | 'unverifiable'`: the class mapped for a verifier.
`none` and `delegated` give `live`; `contract` gives `ask-account`; a failed read or a missing
provider gives `unverifiable`.

## VerifyResult (frontend, extended)

Existing fields, plus `code`: `'key-retired'` or absent. `canCheckOnChain` is now also `true` on an
offline `valid` result for a claimed address. The on-chain result sets it to `false`.

## ReceiptOutcome

| Field | Type | Rule |
| :-- | :-- | :-- |
| `kind` | `'success' \| 'reverted' \| 'partial' \| 'unresolved'` | see `contracts/receipt-outcome.md` |
| `frames` | array or `null` | `null` when not type 6 or not readable |
| `frames[].index` | number | position in the transaction |
| `frames[].mode` | `'default' \| 'verify' \| 'sender' \| 'proof' \| null` | from the transaction |
| `frames[].outcome` | `'succeeded' \| 'rolledBack' \| 'failed' \| 'skipped'` | from the receipt |
| `payer` | address or `null` | type 6 only |
