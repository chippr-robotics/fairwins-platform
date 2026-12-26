# Gasless Intents (Specs 035 + 036)

FairWins users can authorize every core action with **one off-chain signature** — no separate
ERC-20 approval, no native gas token. A relayer (spec 036) submits the signed intent; the on-chain
effect is always attributed to the **signer**, never the submitter.

## Two gasless rails

FairWins has **two** distinct gasless mechanisms. They serve different account types and actions;
both keep a self-submit fallback (never-stranded).

| Rail | For | How it's gasless | Docs |
|------|-----|------------------|------|
| **Relayed intents** (specs 035 + 036) | EOAs **and** contract accounts (ERC-1271), for *contract* actions (create/accept/claim/membership/…) and EIP-3009 stablecoin transfers | The **relayer's gas wallet** submits a `…WithSig`/`…WithAuthorization` meta-tx and pays gas | *this document* |
| **Sponsored UserOps** (spec 050) | **Passkey smart accounts** (spec 041), for *account-native* UserOperations — native + USDC transfers, controller changes, first-use deploy | A FairWins-operated **verifying paymaster** reimburses the bundler from a FairWins-funded deposit; the user needs **zero** native token | [passkey-accounts.md](./passkey-accounts.md) + [runbooks/paymaster-operations.md](../runbooks/paymaster-operations.md) |

Why both: the relayer can't move a smart account's **native** token — only the EntryPoint can
execute the account — and passkey **account-native** operations (native transfer, controller
add/remove, first-use deploy) have no `…WithSig` meta-tx equivalent, so they can only travel the
ERC-4337 (paymaster + bundler) rail. (Native USDC *does* accept a contract-account ERC-7598
authorization — proven by `test/fork/usdc-erc1271-authorization.test.js` — but the ERC-7598 bytes
leg isn't yet plumbed through the relayer twins, so passkey USDC moves currently ride UserOps too;
see the passkey-accounts scope note.) The sponsored-paymaster rail is specified in
`specs/050-sponsored-paymaster/` and reuses the same relay-gateway policy engine (screening, quotas,
killswitch) to authorize each sponsorship.

## How it works

```
wallet ──sign EIP-712 intent (+ EIP-3009 payment leg)──▶ relay gateway ──calldata──▶ OZ Relayer ──tx──▶ chain
   │                                                        (policy)                  (mechanics)
   └────────────────────── self-submit fallback (user pays own gas — always available) ──────────────▶ chain
```

- **Intent leg** — an EIP-712 struct (e.g. `ClaimPayoutIntent`) signed under the verifying
  contract's domain (`FairWins WagerRegistry` / `FairWins MembershipManager`, version `1`,
  chainId + proxy address). Binds the acting address, every action parameter, a single-use random
  32-byte nonce, and a validity window.
- **Payment leg** (money-in actions only) — an EIP-3009 `ReceiveWithAuthorization` signed under the
  **stablecoin's own** domain, `to` = the consuming contract. Its nonce is stapled into the intent's
  `paymentNonce`, and the contract asserts `stakeAuth.value == signed amount` and
  `stakeAuth.nonce == paymentNonce` — a relayer can censor, but can never substitute, redirect, or
  resize a payment.
- **Fee netting** (optional, admin-toggled `setFeeNetting`) — a second, bounded authorization
  settled atomically to a segregated `gasFeeRecipient` (never the relayer hot key).

### A matching signature is checked against the account (spec 126)

When ECDSA recovery produces the actor (or the payer), the gateway reads that account's code on the
intent's chain before accepting it, fresh every time (`services/relay-gateway/src/identity/accountKey.js`):

| Account code | Signer-attributed | Payment class |
|---|---|---|
| none, or an EIP-7702 delegation | accepted | accepted |
| `0xef0101…` (original key turned off) | `400 signer_key_retired` | `400 signer_key_retired` |
| any other code | ERC-1271 decides | `400 invalid_signature` |
| could not be read | `503 chain_unavailable` | `503 chain_unavailable` |

A 503 sends the app to self-submit. `signer_key_retired` does not: that key cannot send a transaction
either. A signature that does not recover to the actor takes the ERC-1271 path as before and reads no
code; an ERC-1271 call that cannot be made there is now `503`, not `invalid_signature`.

This is stricter than the contracts, which accept an ECDSA match without looking at the account. See
`specs/126-retired-key-verdicts-and-frame-reads/research.md` R4.

**What counts as the account saying no.** An empty or non-magic return, or a call the node executed
and saw fail: JSON-RPC code 3, hex revert data, or a node message saying revert, invalid opcode or out
of gas. ethers reports *every* JSON-RPC error on `eth_call` as `CALL_EXCEPTION`, so the node's own
error is read (`isExecutionFailure`). A rate limit, "header not found", an internal error or anything
unrecognised is unverifiable (`503`), never a decline.

**Time budget.** The browser stops waiting for a relay request at 15 s, so the gateway refuses
(`503 chain_unavailable`) instead of submitting once 12 s have passed, and does not submit (or retry
the engine) for a caller that has hung up. Neither covers the engine's own time, which is why the
client does not rely on them: see [No answer is not a refusal](#no-answer-is-not-a-refusal-b-054).

**A silent endpoint is tried last.** The reads are sequential, so without this every one of them would
pay a dead endpoint's 4 s again. An endpoint that times out or fails at transport level (refused,
reset, non-2xx, unreadable body) moves to the end of its chain's order for 30 s
(`config/providers.js`). It is still tried if the others fail, and one success restores it. A JSON-RPC
error or a revert is an answer and moves nothing. The gateway only reads the latest state (writes and
nonces belong to the engine), so the order changes who answers, not what is asked; during the 30 s a
lagging secondary answers every read first, the sanctions screen included. Before, it answered
only the calls on which the primary had just failed.

Measured with the real provider, 4 s timeout, 50 ms live endpoints (first request / next request):

| Endpoints | EOA, payment | Contract account | Pool join |
|---|---|---|---|
| all healthy | 0.3 s / 0.2 s | 0.3 s / 0.2 s | 0.3 s / 0.2 s |
| primary of 2 hanging | 4.2 s / 0.2 s | 4.2 s / 0.2 s | 4.3 s / 0.2 s |
| 2 of 3 hanging | **503 at 6.1 s** / 4.2 s | **503 at 6.1 s** / 4.2 s | 8.3 s / 0.2 s |

**What remains with two of three endpoints dead.** The account-code read has one 6 s deadline, which
two 4 s timeouts exceed. A request that finds both in their configured place is refused (the app
self-submits). The abandoned read still finishes and moves the second one back, so requests after it
relay. This can recur each time the 30 s period ends. The quota and dedup behaviour is unchanged.

## Contract architecture: the registry facet split

`WagerRegistry`'s implementation sits against the EVM 24 KB code-size limit (24,460 of 24,576 bytes
before this feature), so the intent surface ships as a **second implementation facet**:

| Piece | Role |
|-------|------|
| `contracts/wagers/WagerRegistryCore.sol` | Abstract: THE storage layout + all internal action bodies (actor-threaded). Both facets inherit it, so layouts cannot drift. Validated by `npm run check:storage-layout`. |
| `contracts/wagers/WagerRegistry.sol` | Main facet (the UUPS implementation): every pre-existing external + a `fallback()` that delegatecalls unknown selectors to the extension. |
| `contracts/wagers/WagerRegistryIntents.sol` | Extension facet: the `…WithSig`/`…WithAuthorization` twins, `invalidateNonce(+WithSig)`, `setFeeNetting`, and the relocated cold paths `batchExpireOpen` / `autoResolveFromPolymarket` / `autoResolveFromOracle`. |
| `contracts/upgradeable/SignerIntentBase.sol` | Shared mixin: EIP-712 verify + ERC-7201-namespaced per-signer replay-nonce map + invalidation. Zero sequential storage — safe to add to live proxies. |

Callers see **one contract at the proxy address**: one ABI (merge `WagerRegistry` +
`WagerRegistryIntents` artifacts — see `test/helpers/proxy.js#mergeAbis`), one event stream, one
EIP-712 domain (under delegatecall `address(this)` is the proxy). `setIntentExtension` is gated by
`UPGRADER_ROLE` because pointing the fallback at new code is equivalent in authority to an upgrade.

`MembershipManager` (11 KB) hosts its four twins inline — no facet needed. Its EIP-712 domain is
initialized by `initializeIntents()` (`reinitializer(2)`) during the in-place upgrade.

## Twin invariant

Every covered action has two entrypoints with **identical checks and effects** against the acting
identity (`msg.sender` for self-submit, the recovered signer for intents): sanctions screen,
membership gate, ownership, freeze — all fail-closed on the signer. The self-submit path is never
removed: it is the guaranteed fallback when no relayer is reachable.

Covered: create / accept / accept-open (money-in) · claim payout / refund / declare & revoke draw /
cancel open / decline / declare winner (no-stake) · membership purchase / upgrade / extend
(money-in) · voucher redeem (no-stake).

## Replay + invalidation

- Nonces are client-generated random 32-byte values, single-use per `(contract, signer)`,
  usable out of order. State: `authorizationState(signer, nonce)`.
- Cancel an unsubmitted intent: `invalidateNonce(nonce)` (self) or
  `invalidateNonceWithSig(signer, nonce, validBefore, sig)` (relayed).
- Cancel an unsubmitted payment leg: the token's `cancelAuthorization`.

## No answer is not a refusal (B-054)

A self-submit is a **second, separately built transaction**. It uses neither the intent's nonce nor
the EIP-3009 nonce, so if the relayed copy also lands, both can take effect. So the app self-submits
by itself only when the intent was certainly not taken.

### What a second submission does, by action

From the contract code.

| Action | A second submission |
|---|---|
| `createWager` | **takes effect**: a second wager, the stake escrowed twice, both acceptable |
| `extendMembership` | **takes effect**: charged twice |
| `poolCreate` | **takes effect**: a second pool (no funds, but gas and confusion) |
| `acceptWager`, `acceptOpenWager` | reverts `NotOpen`; the self-submit path leaves a token approval behind (unlimited for an open accept) |
| `claimPayout`, `claimRefund`, `cancelOpen`, `declineWager`, `declareWinner`, `revokeDraw` | reverts |
| `declareDraw` | no-op or revert; a late relayed declare after a revoke adds consent again |
| `purchaseTier`, `upgradeTier`, `redeemVoucher`, `invalidateNonce` | reverts |
| `poolJoin`, `poolCloseJoining`, `poolCancel`, `poolApprove`, `poolClaim`, `poolRefund` | reverts |
| `poolProposeOutcome` | no-op for the same entries; a late relayed older proposal can replace a newer self-sent one |
| callsign actions (no app call sites) | revert, or only restart the repoint timelock |

### What a post's answer means

| What came back from `POST /v1/intents` | Read as |
|---|---|
| `429` | not taken: self-submit |
| `503` with a gateway error body and no `submission: "unknown"` | not taken: self-submit |
| other `4xx` | refused (`RelayRejected`) |
| timeout, dropped connection, any other `5xx` or `408`, `409 duplicate_in_flight`, `2xx` without an `intentId` | **unknown** (`RelayOutcomeUnknown`) |
| an older gateway's `503 … submission engine unavailable` (no `submission` field) | **unknown** |

`error.submission` is `"none"` only when the engine provably never took the transaction. When it is
`"unknown"`, the three actions that could happen twice (`REPEATABLE_ACTIONS`) are answered
`500 submission_unknown`, so an app from before this change does not self-submit them.

### Finding out

The chain first, then the gateway.

- `authorizationState(signer, nonce)` on the verifying contract (the token, for a pool join), read at
  one block. **A used nonce is not "done": cancelling uses it too.** The events say which
  (`IntentNonceUsed` / `NonceInvalidated`; `AuthorizationUsed` / `AuthorizationCanceled`), searched by
  signer and nonce over a bounded range, from the chain's log endpoint
  (`config/logScanEndpoints.js`, `getLogScanClient`). The range starts at a block mined before the
  signing, found from block timestamps (chains make blocks at very different rates), and is searched
  forward in at most 30 windows, never more than 3,000,000 blocks back. If they cannot be read the answer is "done or
  cancelled, we cannot tell yet", never a success, and the record is **kept**: it can be checked again,
  or dismissed from the notice. Unused at a block at least 120 s past `validBefore` means it never can
  take effect. A failed read means nothing.
- `GET /v1/intents/lookup/{chainId}/{uniquenessMarker}` answers
  `in_progress | accepted | not_submitted | unknown`, or `404` for no record. Only `not_submitted`
  means not submitted. No signer is in the URL or the answer. The record is in memory, per instance,
  24 h: after a restart, or on another instance, the answer is `404`.

### What the member is offered

When neither settles it (`components/intents/RelayDecisionHost.jsx`): check again; send **the same
signed request** from their wallet (only one copy can take effect); cancel it with `invalidateNonce`
(not for a pool join); or close.

A relayer `failed` answer is not the end of a signature. While the nonce is unused and in time the
record is kept, nothing new is signed, and the same choices are offered. A button named "Check this
request" (membership purchase, wager acceptance) calls `check()`, which asks about that one request and
never signs or sends. The account, signer and network are checked at the moment of sending,
because a cancel from another account burns that account's nonce and changes nothing.

When another tab or press holds the send, this one signs nothing. It says whether that is the same
request or another one; only an equal request may later stand in for it, and another one's success is
never reported as this one's.

A check never answers "nothing to check" for a request it cannot see:

- **Another account or network is selected, or the signer cannot be read**: it says which account to
  connect and which network to switch to, and stays a check.
- **The record was removed since** (settled from the notice or another tab): the chain and the gateway
  are asked again, from any account and network. Done is reported as done, never as something to start
  again. If neither settles it, the record is kept again.

**Check again never signs or sends.** If it finds the request definitely not taken (the gateway says
`not_submitted`, or it expired unused), the record is cleared, the member is told, and they start
again themselves. The one automatic self-submit is in the same press, when a definite "not submitted"
arrives before the member has been asked anything.

After the standing notice settles a request it sends `fw:request-settled`, and the surfaces that have
a re-read run it (`useOnRequestSettled`): the pool page, My Pools, the wager list, vouchers,
membership details and roles. The wager acceptance page (`MarketAcceptancePage`) has no re-read and is
not wired.

### Earlier requests

An unsettled request is kept on the device (`fw_relay_unsettled_v1`, not backed up) until it is
settled, including one the relayer accepted and has not confirmed. While nothing is working on it, a
standing notice under the header (`UnsettledRequestNotice`) lists each one of this account for review
(remounted when the account changes, which also closes a question it had open), with **Dismiss** for
one that is used but unexplained or past its time limit **by the chain's block time** (the device clock
can be set; with no block time, age is no ground). The button that made
it may be gone, or a form check may refuse before anything looks. Settling there starts nothing new. The next run of the same action on the same thing, by the same
signer, also settles it before anything new is signed. It stands in for the new
request **only when every parameter, the payment and the contract are equal**. Otherwise the member is
told what the earlier one was, it is settled on its own, and the new one is not sent in that run; they
start it again. **The device clock decides none of this.** By the chain's block time, signatures (the claim-code proof
inside `params` included) are dropped an hour past `validBefore` and the record a week past it; while
the block time cannot be read, both are kept. Above 50 records, ones the chain shows over are dropped
early, never one that may still be valid. The same clock decides what the dialog says about the time
limit and whether it offers Send and Cancel: unread, it says so and offers both (the contract refuses
a late one). Polling is budgeted on a monotonic clock and reports `expired` only on the chain's word. Amounts are
shown only for the chain's stablecoin, in its own decimals; a pool payout proposal does not carry its
token, so it names winners and no amounts. One send at a time per action and subject
is held with a Web Lock where the browser has one.

### What still does not hold

A record on one device says nothing on another, and clearing site data forgets it. A browser without
Web Locks can sign twice from two tabs. A gateway that answers "not taken" and then submits anyway is
trusted. A session with no transaction signer can only check or wait for `validBefore`. Apps released
before this change still self-submit after their own 15 s timeout.

Passkey UserOps have the same shape. A signed send without a clear refusal from the bundler is
reported as unresolved, never as failed. The self-funded retry is made only after a refusal or silence
that paying could get past, carries the same nonce, is not made when no nonce could be pinned and the
first may have landed, and nothing it is told clears an earlier unanswered attempt. A passkey prompt
that was closed, stopped or failed (`Authentication.SignFailedError` in viem, or a bare `AbortError` /
`SecurityError`) is never followed by a second prompt on its own. See `lib/passkey/sendError.js` and
[transaction-lifecycle.md](./transaction-lifecycle.md).

## Frontend

`frontend/src/lib/relay/` is the one client every flow uses:

- `intentTypes.js` — re-exports the EIP-712 struct definitions and binds the per-contract domain
  builders, plus the FR-020 stablecoin-domain pre-sign check (`domainVersion` in
  `config/networks.js`: native USDC `'2'`, bridged `'1'`, Mordor USC `null` ⇒ payment intents
  unavailable, self-submit only).

  **The structs and the FairWins domains are NOT defined here.** Both live once, in
  `packages/intent-types` (`@fairwins/intent-types`), imported by this app and by the relay gateway,
  and both halves of the EIP-712 digest are gated against the Solidity by
  `test/intent/TypehashParity.test.js`:

  - `INTENT_TYPES` / `OPEN_ACCEPT_TYPES` vs each contract's `*_TYPEHASH` literal, **in both
    directions** — a struct present in the package but not the contracts fails, and so does one the
    contracts verify but the package no longer defines.
  - `CONTRACT_DOMAINS` (+ `DOMAIN_SOURCES`, `domainFor`) vs each contract's own
    `__EIP712_init(name, version)` arguments. A correct struct signed under a wrong domain is just
    as dead as a wrong struct — the domain separator is half the digest — so it is gated the same
    way, not by convention.

  Do not retype a struct or a `{ name, version }` pair anywhere else; add it to the package.
- `intentClient.js` — `signIntent` / `relayIntent` / `pollStatus` / `probeHealth` / `makeRelayer`.
  `VITE_RELAYER_URL` unset ⇒ `makeRelayer` returns null ⇒ everything self-submits.
- `useIntentAction.js` — the **never-stranded enforcement point**: relayer unset, unhealthy, 429,
  an explained 503, or `payment_unsupported_on_chain` ⇒ transparent fallback to the caller-supplied
  `selfSubmit()`; no settling answer ⇒ the flow above. Status is honest: never `confirmed` before the
  chain or the relayer says so.
- `sentIntent.js` — what is known about a posted intent: chain read, gateway lookup, the send and
  cancel transactions, and the on-device record of unsettled ones. The calldata comes from
  `@fairwins/intent-types/entrypoints`, which the gateway also uses.

## Relayer (spec 036)

See `services/relay-gateway/README.md` (policy gateway: signer recovery, fail-closed sanctions
re-screen, dedup, quotas, kill switch, audit) and `services/oz-relayer/README.md` (submission
engine: nonce lanes, gas pricing — legacy type-0 on ETC/Mordor — inclusion tracking, KMS-held hot
key). Runbook: `docs/runbooks/relayer-operations.md`.

Spec 050 adds a second responsibility to this same gateway: a `POST /v1/paymaster` ERC-7677
endpoint that runs the identical policy pipeline (killswitch → chain → sanctions → quotas, plus a
per-op cost ceiling) and, on grant, **signs a sponsorship** for the verifying paymaster with a
KMS-held signer key (returns `paymasterAndData` rather than submitting a tx). The bundler (alto)
still submits. See [runbooks/paymaster-operations.md](../runbooks/paymaster-operations.md).

## Upgrade & rollout

```bash
npm run check:storage-layout                                            # gating
npx hardhat run scripts/deploy/upgrade-gasless-intents.js --network amoy
npm run sync:frontend-contracts:amoy
# optional: FEE_ENABLED=true FEE_RECIPIENT=0x... FEE_MAX=1000000 \
#   npx hardhat run scripts/operations/set-fee-netting.js --network amoy
```

Rollout: **Amoy** (full flow) → **Mordor** (no-stake intents only — USC lacks EIP-3009) →
**Polygon** (after the 025/027 UUPS migration; the recorded Polygon addresses predate the proxy
migration). Storage deltas: WagerRegistry `__gap` 48→45 (fee scalars ×2 + `intentExtension`),
MembershipManager `__gap` 49→47 (fee scalars ×2); the nonce map is namespaced (zero gap).
