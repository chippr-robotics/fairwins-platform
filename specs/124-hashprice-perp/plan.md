# Implementation Plan: HashPerp — the ETC hashprice swap in Trade, behind a fee wrapper

**Branch**: `claude/stoic-goldberg-emzimv` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/124-hashprice-perp/spec.md` (issue #1781)

## Summary

HashPerp keys every balance and position to `msg.sender` and offers no way to act for another
account, so whatever sits "in front" of it IS the position's owner. A shared router would be a
custody ledger that cannot be reconciled (close proceeds are credited by third-party calls and the
amount is not stored). The wrapper is therefore one immutable ERC-1167 **account per member**,
callable by that member only, which forwards to HashPerp and takes the spec-060 platform fee on a
request to open. A UUPS **factory** creates accounts and answers, for a new position only, whether
it is allowed (pause, sanctions) and what it costs (`hashperp.open` rate and treasury).

The UI is a third view inside Trade (**Hashprice**, beside Swap, Wrap and Perps): market figures,
a ticket, the member's positions and account balance, built from the existing sheets, tiles, pills
and brand tokens. Every figure is a three-state chain read on the market's own network.

## Technical Context

**Language/Version**: Solidity 0.8.24 (viaIR, runs 1, EVM `paris`); JavaScript ES2022, React 18,
Vite 8.

**Primary Dependencies**: OpenZeppelin 5.4.0 (Clones, Initializable, ReentrancyGuardUpgradeable,
PausableUpgradeable), `contracts/upgradeable/UUPSManaged.sol`, `contracts/fees/IFeeRouter.sol`,
`contracts/interfaces/ISanctionsGuard.sol`; ethers v6 and existing app seams. No new package
(spec 075).

**Storage**: factory state only (append-only, `__gap[44]`). No synced object, no device pref, no
subgraph entity, no gateway module.

**Testing**: Hardhat (unit, integration against the REAL HashPerp v0.4.0 bytecode, upgrade,
frontend-ABI parity), Medusa property harness, scoped Vitest for the view and its libraries.

**Target Platform**: Mordor (63) first; Ethereum Classic (61) once the market and a FeeRouter exist
there. Web/PWA and the native shells (no native seam involved).

**Constraints**: HashPerp is compiled for `shanghai` at 0.8.28 and cannot be compiled by this
repo's toolchain; it is exercised from a recorded artifact. ETC and Mordor have no bundler, so the
passkey rail cannot submit there. Native coin only: no EIP-3009, no relayed intent.

**Scale/Scope**: 2 contracts + 3 interfaces; 1 deploy script + 1 derivation helper; 1 Trade view
(6 components, 3 hooks, 4 library modules).

## Constitution Check

| Principle | How this feature meets it |
|---|---|
| I. Security-first contracts | Impact analysis before code ([keel-impact-analysis.md](./keel-impact-analysis.md)). Checks → external market call → fee transfer, under `nonReentrant`; the account writes no state after initialisation. Pull-only exits to the owner. No admin path to member funds: the absence of an operator, rescue and recipient IS the design. Hard fee cap in the account's own code. Named custom errors only (spec 112). Slither baseline may only shrink; Medusa harness added. |
| II. Test-first, comprehensive | Unit + integration against the real market bytecode + upgrade test + property harness. `contracts/hashperp` joins `VALUE_DIRS`, so the value-path coverage floor applies. |
| III. Honest state | Three-state reads; unreadable is never zero; the ETC address is derived and labelled not deployed; rate 0 draws no fee line; the fee is never "free"; unaudited/testnet status is stated on the surface. |
| IV. Fail loudly in CI | Storage-layout, bytecode-digest (additions only), contract-gates, FinOps C2a, tenant validation, e2e matrix, brand guards. Nothing is skipped or marked `continue-on-error`. |
| V. Accessible, consistent frontend | Existing components (`ActionSheet`, `NetworkPill`, stat tiles), `theme.css` tokens only, 36 px targets, labelled controls, both themes and both viewport profiles checked by screenshot. |

**Gate result**: pass. One recorded deviation: the money-path flows have no on-chain Cypress
coverage in this change (matrix rows `absent`, tracked by #1781). The policy requires it before the
flows are offered; they are offered nowhere until the factory is deployed, and the Hardhat
integration suite covers the same transactions against the real market.

## Project Structure

```text
contracts/hashperp/
  IHashPerp.sol                  subset of the market the account calls
  IHashPerpAccount.sol           events, errors, surface
  IHashPerpAccountFactory.sol
  HashPerpAccount.sol            immutable clone template (market address in code)
  HashPerpAccountFactory.sol     UUPS; pause, screening, rate + treasury for NEW positions
contracts/mocks/MockHashPerp.sol (+ small mocks)   test only
contracts/test/HashPerpAccountFuzzTest.sol          Medusa
test/hashperp/                    unit, integration (fixtures/HashPerpHarness.json), ABI parity
test/upgradeable/HashPerpAccountFactory.upgrade.test.js
deployments/hashperp-create2.json                   CREATE2 inputs (what the address is a function of)
scripts/deploy/lib/hashPerp.js                      derivation + record check (no hardhat)
scripts/deploy/predict-hashperp.js                  prints / checks derived addresses
scripts/deploy/deploy-hashperp-accounts.js          template (CREATE2) + factory (proxy) + fee service
frontend/src/config/hashPerp.js                     networks, derivation twin, availability
frontend/src/abis/HashPerp*.js
frontend/src/lib/hashperp/{math,errors,reads,calls}.js
frontend/src/hooks/useHashPerp{Market,Account,Trade}.js
frontend/src/components/hashperp/                   view, tiles, ticket, positions, action sheet
```

## Design decisions (binding for tasks)

**D1. One account per member, not a router.** See spec § "What a fee wrapper in front has to
mean". The account is the HashPerp account of record; `ownerOfAccount` on the factory is the only
platform-side index.

**D2. The market address lives in the template's CODE.** `HASH_PERP` is an immutable of the
template; a clone delegates to that code and so can never be pointed elsewhere. The factory copies
it at `initialize` and `setAccountTemplate` refuses a template for another market.

**D3. The factory is read in exactly one place: opening.** `openTerms(owner)` reverts when paused
or screened and returns `(feeBps, treasury)`. Exits never read it. This is the mechanism behind
FR-004: the worst a hostile upgrade can do to an EXISTING account is price or refuse the next
position, inside `min(250, maxFeeBps)` and `maxFee`. It says nothing about accounts not yet
created: the template of a future account, the coin of a first open (it passes through the
factory) and the answer to `accountOf` are trusted to the admin and upgrader (FR-004a).

**D4. The fee is on entry notional, and only there.** Charging exits would tax the hedger leaving
a losing position and would make a pause or a broken treasury able to trap value. Charging entry
alone keeps every exit unconditional. The fee is a function of `size × index`, not of margin, so
it cannot be reduced by under-margining and does not scale with leverage choice.

**D5. `maxFeeBps` binds the rate; `maxFee` binds the amount.** The member commits to a size in
hashrate, so the fee's base is an oracle reading at inclusion. A rate ceiling is a complete
consent only when the base is a number the member typed, which is the spec-060 wrappers' case and
not this one. The account therefore takes a second ceiling in wei and reverts above it. The app
sets it to the quote plus 10% and sends exactly that for the fee; the remainder is credited to the
account's HashPerp balance, never kept by the account (`ResidualFunds` check against the balance
before the call). (Added after review: with the rate ceiling alone, a rise in the index raised the
fee past the allowance and the shortfall came out of the account's balance at the market.)

**D6. First use is one transaction.** `createAccountAndOpen` clones, initialises and opens. The
factory forwards `msg.value` and holds nothing.

**D7. Service kind `ConfigOnly`.** The FeeRouter's `Wrapped` path is USDC into an ERC-4626 vault.
Here the router is the rate and payee store; the account charges. `MAX_FEE_BPS` in the account
equals the registered cap and binds even if the router is replaced.

**D8. CREATE2 address is derived, never typed.** `deployments/hashperp-create2.json` holds the
factory, salt and init-code hash per network; `predictHashPerpAddress` computes the address and
`--check` fails if a recorded address differs. The frontend carries the same three inputs and the
same arithmetic; a root test holds the two together. "Deployed" is a separate fact, recorded in
`deployments/<network>-v2.json` and synced to `config/contracts.js`.

**D9. Availability is two facts.** Market recorded ⇒ tab and read-only market. Factory recorded ⇒
trading. Neither is inferred from the other.

**D10. Write rail follows the signer** (spec 105 rule): injected wallet or hardware/legacy signer
on the market's network, wallet switched at tap time with both networks named on refusal; passkey
sessions get the reason and no button; a vault session acts as the vault (its account belongs to
the Safe).

**D11. Positions are found three ways, in order.** HashPerp has no per-owner index. (1)
`getPositions(offset, limit)` is paged at ONE block and filtered by the account, bounded at 500;
the market reorders its list on a close, so unpinned pages can miss a position. (2) Past the
bound, the account's own `OpenRequested` log names the positions it requested and each is read by
number. (3) If that log cannot be read whole, the list is marked partial and a position can be
found by its number. An exit is never unreachable because the market is large. (Reworked after
review: the first version stopped at an unpinned step 1.)

**D12. FinOps: registered, not read.** The catalogue names `hashperp.open` (C2a requires it) as
`planned` with no metric: the fee is native coin sent by member accounts, the FeeRouter emits
nothing, and on Mordor the coin has no value. Promotion needs a native-coin collector on ETC.

## Deployment (operator, not this change)

1. Mordor: `npm run deploy:hashperp:accounts -- --network mordor` with the floppy keystore.
   Deterministic template, proxy factory, admin = the chain's Safe, service registered at cap 250 /
   rate 0. Then `npm run sync:frontend-contracts`.
2. ETC: needs HashPerp at the derived address and a FeeRouter first.

See `docs/runbooks/hashperp-operations.md`.
