# Contract: account-key verdict

## Shared cases

Exported beside the rule and run by both test suites (SC-001). Every case starts from a correct
ECDSA signature by the claimed account's key.

| Case | Code | Expected |
| :-- | :-- | :-- |
| no code | `0x` | valid |
| delegated | `0xef0100` + 20 bytes | valid |
| retired | `0xef0101` + 20 bytes | refused: key retired; the account is not asked |
| retired, malformed | `0xef0101` alone | refused: key retired |
| delegated, wrong length | `0xef0100` + 19 bytes | the account decides |
| contract that accepts | other code, returns the magic value | valid |
| contract that declines | other code, returns anything else | invalid |
| unreadable | read fails | unverifiable |

And one case where the key does not match: behaviour is unchanged, and the code is **not** read.

## Gateway answers

| Surface | Retired | Unreadable | `contract` class |
| :-- | :-- | :-- | :-- |
| `POST /v1/intents`, both classes | `400 signer_key_retired` | `503 chain_unavailable` | signer-attributed: ERC-1271 decides. Payment: `400 invalid_signature` |
| Member API and API-key identity | `401 key_retired` | `503 auth_unverifiable` | ERC-1271 decides |
| API-key revocation | `401 key_retired` | `503 auth_unverifiable` | ERC-1271 decides |
| x402 payment | `402 payment_key_retired` | `503 settlement_unavailable` | `402 payment_signature_invalid` |

- Payments use the token's `v, r, s` form, which has no ERC-1271 path. A contract account is refused
  there today and still is.
- x402 checks this before it claims the nonce, so a refused or unreadable payment can be retried.
- The reason text names the retired key and the network. It never suggests another way to use it.
- New codes go into `memberApi/contract.js`, `openapi.js` and the developer guides in the same change.

## Verify

| Step | Situation | Status | Title |
| :-- | :-- | :-- | :-- |
| Offline | recovered address is the claimed one | `valid` | "Signed with this address's key" |
| On-chain | `none` or `delegated` | `valid` | "Signature is valid" |
| On-chain | `retired` | `invalid`, `code: 'key-retired'` | "This key has been retired" |
| On-chain | `contract` | the account decides | as today |
| On-chain | unreadable | `unverifiable` | "Could not be checked" |

- The offline text says the match proves control of the key, and that the account may have stopped
  using it. The offline check still makes no request.
- The retired text says the signature *was* made with that key, and that the account no longer
  accepts it on the network checked. It makes no claim about when the message was signed.
- The verdict is for one network. The text names it, because the same address can differ elsewhere.
