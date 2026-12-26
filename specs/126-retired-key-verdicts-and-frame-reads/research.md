# Research: Retired-key verdicts and frame-transaction reads

Background: `docs/research/frame-transactions-and-pq-signatures.md`. This file records only the
decisions this plan needs. Everything here was read from source or from the drafts on 2026-12-25;
nothing was run against a live devnet.

## Pinned revisions

| Source | Revision |
| :-- | :-- |
| execution-apis #907 (unmerged) | `a268a20568296b21319f2564f46b34de003cc487` |
| fukuii `hegota-devnet-1` | `d3e71bf` |
| Tested libraries | ethers 6.17.0, viem 2.56.5 |

The EIPs are drafts read from `ethereum/EIPs` master on 2026-12-26. Commit ids could not be read, so
they are pinned by the sha256 of the text:

| Draft | sha256 |
| :-- | :-- |
| EIP-7851 | `2145312ea0b2545b295b72d67ce66a7a15d7dc6c3da67f77c5166fb45cc7d94c` |
| EIP-8151 | `2a558598f861bdab7fcdf7ac3a3b115ed7f2ef4489b69bb786fbfb4e66a7c363` |

A new revision of #907 means re-recording the fixtures, not editing them by hand.

## R1. What does an ECDSA match prove?

**Decision**: follow EIP-8151's account rule off-chain. A match counts for an account with no code
or with exactly `0xef0100` + 20 bytes. It does not count for any other code.

**Rationale**: an off-chain check that accepts what the chain refuses costs us gas, or lets a
retired key act. EIP-8151 is the draft that says which is which, so one rule serves both sides.

**Difference from EIP-8151**: that draft lets an account vouch for a signature inside one
transaction. An off-chain check cannot see that, so it refuses. This is the safe direction.

**Why a retired key does not fall through to ERC-1271**: the account's delegate may itself use
`ecrecover`. On a network without EIP-8151 it would endorse the retired key. FR-001 says refuse.

## R2. What does the extra read cost?

**Decision**: always on. No flag and no per-network switch. Intents and payments are never cached.
API-key checks cache a successful read for 60 seconds per account; a failure is never cached.

**Rationale**: a flag that someone must remember to turn on when a network upgrades is how this
check would be missed. The read runs only after a signature has matched, so a bad signature costs
nothing. Intents and payments already need a chain read before they are accepted (screening,
balance), so they gain no new dependency.

**What gets worse**: two paths that needed no chain read for a wallet account now need the reference
chain. **API-key revocation** and the **`address` identity tier** (builder signing, Bitcoin broadcast
and marketplace writes, once identity enforcement is on) answer "unverifiable" while it is
unreachable, and permanently on a gateway with no provider for that chain. The member-API routes
already needed it (membership and screening), so only their error code changes. The 60-second cache
covers an account seen in the last 60 seconds, no longer. A key retired within that window can still
use the member API.

**Rejected**: treating an unreadable account as live. That is FR-002's failure.

## R3. Where does the rule live?

**Decision**: a subpath of `@fairwins/intent-types`.

**Rationale**: the gateway and the frontend already import that package, it resolves under plain
Node, and it has no dependencies. Mini-app packages do not import the new path, so their bytes do
not change; the byte gate confirms it.

**Rejected**: a new package (changes the root lockfile) and two copies (what spec 075 removed).

## R4. Contracts (FR-006)

**Decision**: no contract change. **On a network that adopts EIP-7851 without EIP-8151, our
contracts would accept a retired key.** On a network that adopts both, the precompile refuses it.

| Contract | Upgradeable | If a check were added |
| :-- | :-- | :-- |
| `SignerIntentBase` in the wager registry intents facet, membership, callsigns, mini-app registry and pool factories | Yes | In-place upgrade |
| `SignerIntentBase` in wager and funding pools | No: immutable clones | New pools only |
| Passkey account with a wallet owner | By each member | Each member approves it |
| Safe v1.4.1 owner signatures | No, and not ours | Cannot be added |
| Payment tokens (EIP-3009) | Not ours | Cannot be added |

`FairWinsVerifyingPaymaster` also recovers a signature, but of a platform key, not a member's.

**Rationale**: a check of our own would cover the first two rows only. The Safe and the payment
token would stay open. The protection belongs in the precompile, which is why our ECIP-1133 feedback
includes EIP-8151. A check added now would also charge every relayed action an account read for a
state no network allows.

**What reopens this**: a network where FairWins has contracts schedules EIP-7851 without EIP-8151.
Pools last up to 180 days and cannot be changed, so the fix must ship at least 180 days before
activation to cover them all. Tracked as backlog item B-037.

## R5. When is a failed frame transaction "partial"?

**Decision**: a type-6 receipt with status 0 is `partial` when a `DEFAULT` or `SENDER` frame has
outcome `succeeded`. It is `reverted` when none has. It is `unresolved` when the frame modes or
outcomes are missing.

**Rationale**: the receipt does not carry frame modes. Every mined frame transaction has at least
one successful validation frame, or it would not have been included. Counting any success would
therefore call *every* failure partial. `PROOF` and `VERIFY` frames cannot change state, so they are
not effects. The modes come from the transaction.

`rolledBack` frames have status 1 and no surviving effect, so the reading uses `outcome`, never the
frame status alone.

## R6. Who paid?

**Decision**: for type 6, a report uses `payer`. If the member did not pay, it says so. If they did,
the fee is shown as unavailable with a reason.

**Rationale**: today a report charges the fee to `from`. A sponsored frame transaction would be
booked as a cost the member never had. #907 also says gas used times price is a **lower bound** for
type 6, and a tax report must not present a lower bound as the fee.

## R7. Where are type-6 responses read?

| Place | Today | Change |
| :-- | :-- | :-- |
| `ethersCompat.waitForReceipt` | status 0 means "reverted" | uses the outcome reading |
| `bridgeStatus.readOriginEvidence` | status 0 ends the search | for type 6, reads the logs first |
| `reportDataSource`, `receiptEnrichment`, `reportBuilder` | drop `payer` and `type` | keep and use them |
| `useOpenChallengeAccept`, `useOpenChallengeCreate`, `useFriendMarketCreation`, `MyMarketsModal`, `RecoverAccountPanel` | test status 0 themselves | use the outcome reading |
| `BridgeView`, `BridgeTab`, `usePools`, `useFundingPools` | read logs, not status | none; surviving logs are correct |
| `trace-transaction.js` | throws | raw RPC read |
| `check-current-state.js` | catches the error and **skips the block silently** | raw RPC read, and names a block it could not read |
| Mini-app packages (`clearpath`, `token-mint`) | test status 0 | none now, see below |

The packages are frozen at a published address. Changing them means a new release and a curator
approval. They only read receipts for transactions they submitted through the host, whose `wait`
now gives the outcome first (it did not before this slice, and it is not the only reader this table
missed: see the corrections in `contracts/receipt-outcome.md`). The next release of each picks this up.
`token-mint`'s own panel still claims success until then.

**Open before any network with type-6 transactions is offered (B-059)**: `VaultQueueView`, `usePools`,
`useFundingPools`, `useVouchers`, `useAdminTx` and `EarnRewardsView` show the sentence and keep a live
button. Other callers have not been judged; `contracts/receipt-outcome.md` lists both groups.

## R8. Protect on a devnet

**Decision**: reuse fukuii's `scripts/hegota-devnet` (`frames.py`, `safe.py`) from a named checkout,
and add only the guard cases.

**Rationale**: `check.py safe` already moved two owners of a 2-of-3 Safe to leanSPHINCS on
devnet-0, and the revoked key was refused with `GS026`. What is untested is our guard. It counts
`approvedHashes` and the executing owner, both of which come from calls, so it should work unchanged.

**Limits**: the chain has no canonical deployers, so contracts go to ordinary addresses. The run
proves the contracts, not the app. It needs a synced node and a funded devnet account, which this
repository's CI does not have.
