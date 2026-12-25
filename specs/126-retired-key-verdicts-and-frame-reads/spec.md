# Feature Specification: Retired-key verdicts and frame-transaction reads

**Feature Branch**: `126-retired-key-verdicts-and-frame-reads`

**Created**: 2026-12-25

**Status**: Reserved. Spec skeleton only; `/speckit-plan` and `/speckit-tasks` follow in the feature
PR.

**Input**: "We need to begin the work of preparing FairWins for frame transactions and post-quantum
signatures." This is the second of two specs from that work. The first is
`125-wallet-independent-encryption-keys`.

## Problem statement

Ethereum's planned frame transactions (EIP-8141, transaction type 6) let an account retire its
ECDSA key and use another signature scheme. Ethereum Classic has a matching draft, ECIP-1133. Three
parts of FairWins would then be wrong:

1. **Checks that accept a retired key.** Our contracts, gateway and Verify screen try ECDSA recovery
   first and accept a match without looking at the account. An account whose code starts with
   `0xef0101` has given that key up. EIP-8151 fixes this inside contracts on networks that adopt it.
   Nothing fixes it in off-chain checks.
2. **Transactions we cannot read.** The proposed RPC format gives a type-6 transaction no single gas
   limit, recipient or value. ethers 6.17.0 throws on it, and throws for a whole block that contains
   one. A failed status means that *some* frame failed, while other frames may have taken effect. Our
   code reads a failed status as "nothing happened".
3. **Protect has not been tested with a post-quantum owner.** A vault with such owners worked on a
   fukuii devnet, but without our policy guard.

No account can retire its key this way on a live network today. This is preparation, not a fix for a
live defect. The standards are drafts and can still change.

Evidence: `docs/research/frame-transactions-and-pq-signatures.md`, sections 5.2, 5.3, 5.5 and 5.8.

## Scope

- One rule for "does this signature speak for this account?", used by every off-chain check.
- A decision, recorded in the plan, for contracts on networks that do not adopt EIP-8151.
- What Verify says, offline and on-chain, about a key that may be retired.
- Reading and showing type-6 transactions and their per-frame results.
- A devnet test of a vault with leanSPHINCS owners and `SafePolicyGuardV2`.

## Out of scope

- Sending frame transactions, sponsoring them, or offering post-quantum accounts to members.
- Encryption keys (spec 125).
- Any change to `SafePolicyGuardV2`. If the test fails, a fix is a new guard version and its own spec.

## User Scenarios & Testing *(mandatory)*

### User Story 1: A retired key cannot act for my account (Priority: P1)

As a member who has retired an ECDSA key, a signature from that key is refused by the relay gateway,
the member API and pay-per-request payments.

**Independent test**: for an account whose code starts with `0xef0101`, a correct ECDSA signature is
refused in each of the three, and the reason names the retired key.

### User Story 2: Verify tells me what a signature proves (Priority: P1)

As a member checking someone's proof, I am told that an ECDSA match proves control of the key, and
that the account's own status needs the on-chain step.

**Independent test**: the offline check makes no network request. The on-chain step reports a retired
key as retired.

### User Story 3: I see what a frame transaction did (Priority: P2)

As a member, when a transaction in my history is a frame transaction, I see which parts succeeded and
which did not, and the page does not break.

**Independent test**: a recorded type-6 receipt with one failed and one successful frame shows both
results, and is reported neither as a full success nor as a full failure.

### User Story 4: We know whether Protect works with post-quantum owners (Priority: P2)

As a maintainer, I have a recorded devnet run in which vault owners using leanSPHINCS approve and
execute under `SafePolicyGuardV2`, and a revoked ECDSA key is refused.

### Edge cases

- The account's code cannot be read.
- The account has an ordinary EIP-7702 delegation (`0xef0100`). Its ECDSA key is still valid.
- An account on the default code cannot answer a contract signature check (ERC-1271).
- The same address has a retired key on one network and a live key on another.
- An unknown future transaction type appears in a block.

## Requirements *(mandatory)*

- **FR-001**: Off-chain checks MUST refuse an ECDSA signature for an account whose code, on the
  network the action is for, starts with `0xef0101`.
- **FR-002**: An unreadable account MUST be reported as unverifiable and retryable. It MUST NOT be
  treated as valid or as a forged signature.
- **FR-003**: Accounts with no code, and accounts with an `0xef0100` delegation, MUST behave as they
  do today.
- **FR-004**: The rule MUST have one definition per runtime, checked against shared test cases.
- **FR-005**: Verify's offline check MUST stay synchronous and offline. Its text MUST NOT claim more
  than control of the key.
- **FR-006**: The plan MUST record how contracts that check signatures are protected on networks
  without EIP-8151, or state that they are not.
- **FR-007**: Reading a type-6 or unknown transaction type MUST NOT break a page, a script or a
  service. A missing field MUST NOT be shown as zero.
- **FR-008**: A type-6 result MUST be read per frame. A partial result MUST be shown as partial.
- **FR-009**: The devnet run MUST record the client version, the network and the draft versions used.
- **FR-010**: Nothing in this feature may offer a member an action that depends on a network upgrade
  which is not live.

## Success Criteria *(mandatory)*

- **SC-001**: Every off-chain check listed in section 5.3 of the research passes the same shared
  cases: no code, `0xef0100`, `0xef0101`, contract account, and unreadable.
- **SC-002**: Recorded type-6 responses are read without an exception in every place that reads
  transactions or blocks.
- **SC-003**: The devnet run is recorded with its result, whether it passes or fails.

## Assumptions

- The type-6 RPC format follows execution-apis #907 at the revision fukuii implements. It is not
  merged. The plan pins the revision.
- A devnet that runs EIP-8141 with leanSPHINCS is available to us.
- Type-6 reads can be tested from recorded responses, without a live network.
