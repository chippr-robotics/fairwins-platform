# Tasks: Retired-key verdicts and frame-transaction reads (spec 126)

`[P]` can run alongside the other tasks in its slice. Tests come before the code they cover.

## Slice 1: rule and gateway (US1) — B-030

- [x] T001 `latch` reviews `contracts/account-key-verdict.md` before any edit.
- [x] T002 `packages/intent-types/src/accountCode.js`: `classifyAccountCode`, the shared cases, and
  the `./account-code` export. No lockfile change.
- [x] T003 Shared-case test in the gateway suite, failing for all three verifiers.
- [x] T004 `getCode` on the failover provider (`config/providers.js`), with the same timeout and
  failover test as the other reads.
- [x] T005 `identity/accountKey.js`: read, classify, map to a verdict; optional 60 s cache of
  successful reads.
- [x] T006 `intent/verify.js`, both intent classes, including the payment authorization.
- [x] T007 [P] `memberApi/auth.js#verifyTypedSignature`, with the cache; covers grants, revocations
  and the API-key identity verifier.
- [x] T008 [P] `x402/verify.js`, before the nonce claim.
- [x] T009 Tests: a mismatching signature causes no code read; a failed read is not cached; a
  retired key is never put to ERC-1271.
- [x] T010 New codes in `memberApi/contract.js`, `openapi.js`, `member-api.md`,
  `agentic-payments.md`, `gasless-intents.md` and the member-API runbook.
- [ ] T011 Gates: gateway suite, mini-app bytes unchanged, container build. Then `witness`.

## Slice 2: Verify (US2)

- [x] T012 `latch` reviews the Verify table in the contract before any edit.
- [x] T013 Shared-case test for `verifyOnChain`; a test that `verifyMessage` returns a plain value
  and makes no request.
- [x] T014 `verifyMessage.js`: `canCheckOnChain` on an offline match; code check in `verifyOnChain`.
- [x] T015 `VerifyMessageForm.jsx`, `VerifySection.jsx`: titles and text; correct the hint that says
  only contract accounts can answer.
- [x] T016 Cypress `retired-key.verify-wording` and `retired-key.verify-onchain`, both widths, with
  `cy.a11yScan`; matrix rows to `covered`; `message-signing.md`.
- [x] T017 `witness`.

## Slice 3: type-6 reads (US3) — B-031

- [x] T018 Fixtures from #907 at the pinned revision: mined transaction, block, and receipts for
  partial, fully failed, rolled-back batch, sponsored, and missing frame data.
- [x] T019 `receiptOutcome.js` with tests, including a failure whose only successes are `PROOF` and
  `VERIFY` frames (must be `reverted`).
- [x] T020 `ethersCompat.waitForReceipt` and the callers listed in R7.
- [x] T021 [P] `bridgeStatus.js`: a surviving deposit log in a partial transaction is a deposit.
- [x] T022 [P] Reports: `payer`, and no fee figure for a type-6 fee (R6).
- [x] T023 [P] The two operator scripts, reading raw RPC; a block that cannot be read is named.
- [ ] T024 Cypress `frame-reads.partial-result`; matrix row to `covered`; `witness`.

## Slice 4: Protect devnet run (US4) — B-032

- [ ] T025 `custos` reviews the cases in `quickstart.md`, then `scripts/devnet/protect-frames/`.
- [x] T026 Backlog item for the contract trigger in R4 (B-037).
- [ ] T027 Run P1 to P11 on a machine with a synced node. Record every result in `research.md` and
  update `docs/research/frame-transactions-and-pq-signatures.md` §5.5.

## Requirement coverage

| Requirement | Tasks |
| :-- | :-- |
| FR-001, FR-002, FR-003, FR-004 | T002 to T009, T013, T014 |
| FR-005 | T013 to T015 |
| FR-006 | `research.md` R4, T026 |
| FR-007, FR-008 | T018 to T024 |
| FR-009 | T027 |
| FR-010 | T011, T017 and T024 review; no slice adds an action |
