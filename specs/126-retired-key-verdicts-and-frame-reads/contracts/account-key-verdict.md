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
| other `0xef` code | `0xef`, `0xef01`, `0xef0102` + 20 bytes, `0xef0100` + 21 bytes | the account decides |
| unreadable | read fails | unverifiable |
| not hex, or no value | `undefined`, `null`, odd length | the rule throws; a gateway caller reports unverifiable |

And one case where the key does not match: behaviour is unchanged, and the code is **not** read. The
refusal therefore covers signatures this gateway recovers itself. If the bytes do not recover here
and the account's own ERC-1271 code endorses them, the account has spoken and they are accepted.

(Bytes that cannot be recovered at all, such as a high-s or 66-byte signature, take that same path.
An account whose delegate uses raw `ecrecover` could endorse its own retired key that way. That is
the account's code speaking, and is accepted as such.)

## Gateway answers

| Surface | Retired | Unreadable | `contract` class |
| :-- | :-- | :-- | :-- |
| `POST /v1/intents`, both classes | `400 signer_key_retired` | `503 chain_unavailable` | signer-attributed: ERC-1271 decides. Payment: `400 invalid_signature` |
| Member API | `401 key_retired` | `503 auth_unverifiable` | ERC-1271 decides |
| API-key identity (`address` tier) | verifier `rejected`, detail `key_retired`; a gated route answers `403 account_proof_required` when enforcement is on | verifier `unverifiable`; `503 auth_unverifiable` when enforcement is on | ERC-1271 decides |
| API-key revocation | `401 key_retired` | `503 auth_unverifiable` | ERC-1271 decides |
| x402 payment | `402 payment_key_retired` | `503 settlement_unavailable` | `402 payment_signature_invalid` |

- When the class is `contract` and the ERC-1271 call itself cannot be made, the answer is the
  "Unreadable" column, never a refusal. A failed execution (code 3, hex revert data, or a node
  message saying revert, invalid opcode or out of gas) or an empty or wrong value is a refusal. A
  JSON-RPC error that is none of those is unreadable, although ethers calls it `CALL_EXCEPTION`.
- `key_retired` joins the token verdicts the paid rail may stand in for, beside `token_revoked`.
  `auth_unverifiable` never does.
- When the class is `contract` and the signature is refused, the reason says the signature matched
  the key but the address is a contract account. It never says the signature did not recover.
- Payments are accepted here from ECDSA signers only. Whether a token version asks a contract account
  itself is the token's business; this gateway does not rely on it.
- x402 checks this before it claims the nonce, so a refused or unreadable payment can be retried.
- The reason says the account turned its original key off on the named network. It does not say the
  account refuses that key everywhere, and it never suggests self-submitting from the same key.
- `key_retired` and `payment_key_retired` go into `memberApi/contract.js`, `x402/requirements.js`,
  `openapi.js` and the developer guides in the same change.

## Gateway timing

The browser abandons a relayed intent at 15 s and self-submits. The extra account read is sequential,
so the gateway refuses (`503 chain_unavailable`, reservation released) rather than submit once more
than 12 s have passed since the request started. This narrows the window for a double send; engine
time comes on top, so it does not close it (backlog B-054). Each account read has one overall
deadline of 6 s and expires to "unreadable".

The failover provider tries an endpoint that did not answer last for 30 s, so later reads do not pay
its timeout again. With two of three endpoints silent, the first read can still pass the 6 s deadline.
Measured figures are in `docs/developer-guide/gasless-intents.md`.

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
