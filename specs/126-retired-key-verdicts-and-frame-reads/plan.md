# Implementation Plan: Retired-key verdicts and frame-transaction reads

**Branch**: one branch per slice into `staging` | **Date**: 2026-12-25 | **Spec**: [spec.md](spec.md)

**Input**: `specs/126-retired-key-verdicts-and-frame-reads/spec.md` (issue #1786); evidence in
[research.md](research.md).

## Summary

An ECDSA match proves control of a key. It proves control of the *account* only while the account
still honours that key. This plan adds that second question to every off-chain check, using one
shared rule. It also reads type-6 results per frame, and tests Protect with leanSPHINCS owners.

No contract changes. The contract exposure is recorded with the event that reopens it (R4).

## Technical Context

**Language/Version**: Node 22 ESM (gateway), React 18 + Vite (frontend), Python 3 (devnet script)

**Primary Dependencies**: none added; the lockfile is untouched (spec 075)

**Storage**: none. The gateway keeps a 60-second in-process cache for API-key checks only

**Testing**: gateway and frontend Vitest over one shared case table; recorded #907 responses;
Cypress no-chain tier at both widths for the three matrix rows; a recorded devnet run

**Target Platform**: relay gateway, web/PWA and native shells, operator scripts

**Constraints**: `verifyMessage` stays synchronous and offline. An unreadable account is never a
verdict. No member is offered anything that needs an upgrade which is not live

**Scale/Scope**: three gateway verifiers, one Verify form, one receipt reader, two scripts, one
devnet run

## Design

### One rule, one definition

`@fairwins/intent-types/account-code` exports a pure function, `classifyAccountCode(code)`, and the
shared cases. Both runtimes import it, so FR-004 holds by construction. It is a subpath of an
existing package because a new workspace member would change the root lockfile.

The rule applies after ECDSA recovery produces the claimed account:

| Account code | Class | Verdict on the ECDSA match |
| :-- | :-- | :-- |
| none | `none` | valid, as today |
| `0xef0100` + 20 bytes | `delegated` | valid, as today |
| starts with `0xef0101` | `retired` | refused as a retired key; ERC-1271 is **not** tried |
| anything else | `contract` | the match does not count; ERC-1271 decides |
| read failed | (no class) | unverifiable, retryable |

When recovery does not produce the claimed account, nothing changes. The full contract is in
[contracts/account-key-verdict.md](contracts/account-key-verdict.md).

### Gateway

`services/relay-gateway/src/identity/accountKey.js` reads the code and applies the rule. The
failover provider gains `getCode`. Codes and call sites are in the contract document. The verdict
is taken on the chain the action is for; the member API has no chain in its signing domain, so it
uses the membership reference chain it already uses for ERC-1271.

### Verify

- Offline: an ECDSA match still returns `valid`, and now also `canCheckOnChain: true`. The title and
  text say the signature was made with this address's key, and that the account's own status needs
  the on-chain step.
- On-chain: an ECDSA match is checked against the account's code first. A retired key returns
  `invalid` with its own title, because "Signature does not match" would be false.

### Type-6 results

`frontend/src/lib/chains/receiptOutcome.js` returns `success`, `reverted`, `partial` or
`unresolved`. See [contracts/receipt-outcome.md](contracts/receipt-outcome.md). `waitForReceipt`
uses it, so a partial result has its own error and is never reported as "nothing happened".
Reports read `payer` for type 6, because the sender need not be the one who paid.

The two operator scripts read the raw RPC response, because ethers refuses the transaction.

### Devnet run

`scripts/devnet/protect-frames/` drives fukuii's harness from a checkout the operator names, and
adds the policy-guard cases listed in [quickstart.md](quickstart.md). It is never part of CI and
never touches a FairWins deployment record.

## Constitution Check

| Principle | Status | Reason |
| :-- | :-- | :-- |
| I. Security-first contracts | Pass | No change under `contracts/`. R4 records the exposure and what reopens it |
| II. Test-first | Pass | The shared case table is written first and fails before each verifier changes |
| III. Honest state | Pass | This is the feature: unknown is not a verdict, partial is not failure |
| IV. Fail loudly | Pass | No gate is relaxed. The devnet run is recorded, not simulated in CI |
| V. Accessible frontend | Pass | Text changes on existing surfaces; `cy.a11yScan` on Verify |

Re-checked after design: no violations, so Complexity Tracking is empty.

## Slices

Each slice is one PR into `staging`, in this order.

1. **Rule and gateway** (US1). Specialists: `latch` reviews the rule first; `relay` on the change.
2. **Verify** (US2). `latch` first; `glass` on the wording.
3. **Type-6 reads** (US3). `glass`.
4. **Protect devnet run** (US4). `custos` first. Needs a machine with a synced devnet node.

Slices 3 and 4 do not depend on 1 or 2. `witness` runs after every slice.

## Project Structure

```text
packages/intent-types/src/accountCode.js            # the rule + shared cases
services/relay-gateway/src/identity/accountKey.js   # reads code, applies the rule
services/relay-gateway/src/{intent,memberApi,x402}/ # three call sites
frontend/src/lib/verify/verifyMessage.js
frontend/src/components/custody/{VerifyMessageForm,VerifySection}.jsx
frontend/src/lib/chains/{receiptOutcome,ethersCompat}.js
frontend/src/data/reports/                          # payer, not sender
frontend/src/lib/bridge/bridgeStatus.js
frontend/src/test/fixtures/frameTransactions.js     # recorded #907 responses
scripts/utils/                                      # two raw-RPC reads
scripts/devnet/protect-frames/
```

## Complexity Tracking

None.
