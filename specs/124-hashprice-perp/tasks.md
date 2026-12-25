# Tasks: spec 124 — HashPerp in Trade, behind a fee wrapper

`[x]` done in this change · `[ ]` open, with where it is tracked. Order is dependency order.

## Phase 0: claim and research

- [x] T001 Issue #1781; backlog B-020 claimed; spec number reserved by PR #1782.
- [x] T002 Read HashPerp v0.4.0; settle "account per member" over "router" (research R1–R4).
- [x] T003 Reproduce the Mordor CREATE2 address from source; derive the ETC address (research R6).

## Phase 1: contracts (`keel`)

- [x] T010 Impact analysis before code (`keel-impact-analysis.md`).
- [x] T011 `IHashPerp`, `IHashPerpAccount`, `IHashPerpAccountFactory`.
- [x] T012 `HashPerpAccount` (immutable clone template; fee on open only; owner-only).
- [x] T013 `HashPerpAccountFactory` (UUPSManaged; pause, screening, `openTerms`).
- [x] T014 Unit tests against `MockHashPerp`; hostile treasury, hostile factory, forced coin.
- [x] T015 Integration test against the real HashPerp bytecode (`fixtures/HashPerpHarness.json`).
- [x] T016 Upgrade test; storage-layout registration; frontend-ABI parity test.
- [x] T017 Medusa property harness; `VALUE_DIRS`, coverage policy, coverage glob.
- [x] T018 Bytecode baseline re-recorded (twelve additions, no existing entry differs; an earlier state moved one harness: research R11); contract gates.
- [x] T019 After review: `maxFee` amount ceiling on every open path; factory docstring states what the admin is trusted with.

## Phase 2: deployment tooling (`mark` scope, main session)

- [x] T020 `deployments/hashperp-create2.json`; `scripts/deploy/lib/hashPerp.js`; `predict-hashperp.js`.
- [x] T021 `deploy-hashperp-accounts.js` (deterministic template, proxy factory, fee service at rate 0).
- [x] T022 `verify.js` catalogue, `sync-frontend-contracts.js` keys, ops role lists, `register-fee-service.js`.
- [x] T023 Record `hashPerp` on Mordor; declare empty keys for ETC.
- [x] T024 `test/hashperp/Create2Record.test.js` (record ↔ deployments ↔ frontend, with must-fail cases).
- [ ] T025 Run the deploy on Mordor and sync. Operator, floppy keystore. Backlog follow-up.

## Phase 3: fee and books (`teller` scope)

- [x] T030 `FEE_SERVICES.HASHPERP_OPEN`; admin Fees tab label.
- [x] T031 FinOps catalogue entry `fee-hashperp-open`, `planned`; dashboards regenerated.
- [ ] T032 Native-coin collector for ETC when the rail is live there. Backlog follow-up.

## Phase 4: frontend (`glass`)

- [x] T040 `config/hashPerp.js`; ABIs; tenant feature `hashperp`.
- [x] T041 `lib/hashperp/{math,errors,reads,calls}.js`.
- [x] T042 `useHashPerpMarket`, `useHashPerpAccount`, `useHashPerpTrade`.
- [x] T043 View, tiles, ticket, positions, action sheet; `hp-` styles on brand tokens.
- [x] T044 Trade tab, `TRADE_HASHPRICE_PATH`, nav-search entry.
- [x] T045 Fee quote from the factory's own router; fee headroom; allowance line.
- [x] T046 Custody seam: `payload.gas` on the single-signer branch (`custos` review: keep).
- [x] T049 After review (`witness`): positions read at one block, completed from the account's own log, findable by number; close sends only what the balance lacks; remembered account when the factory is unread; rail from `resolveWriteRail`; deploy script refuses a zero or codeless guard.
- [x] T050 Second review pass: no address is used until the account itself names the member, and a contradicting factory answer never replaces a confirmed account; a found position is listed at once; `FeeAboveMaximum` has its own sentence; the confirmation names the position; a vault's close sends the whole price; a recorded zero guard is refused on a mainnet.
- [x] T047 Vitest: math, errors, config, reads, calls, trade hook, view (axe).
- [x] T048 Actor-critic screenshots, 40 shots, two rounds (`screenshots/README.md`).

## Phase 5: documents

- [x] T050 `spec.md`, `plan.md`, `research.md`, this file.
- [x] T051 `docs/developer-guide/hashprice-perp.md`, `docs/runbooks/hashperp-operations.md`, site nav.
- [x] T052 `CLAUDE.md` guardrail paragraph.

## Open, outside this change

- [ ] T060 On-chain Cypress tier for the money-path flows (local HashPerp + factory in `setup:e2e`). #1781.
- [ ] T061 Legal texts: a FairWins-fronted perp is not a third-party link-out. Before any ETC enablement.
- [ ] T062 ETC: final parameter set, HashPerp deployment, FeeRouter and SanctionsGuard on 61.
- [ ] T063 Custody Queue: decode HashPerp account calls; gas headroom when a vault proposal is executed.
- [ ] T064 Pin the account template the app accepts (clone code hash, per release), so a template change reaches members only through a reviewed build (B-026).
- [ ] T065 Read Mordor FeeRouter `treasury()` and role holders before a non-zero rate.
