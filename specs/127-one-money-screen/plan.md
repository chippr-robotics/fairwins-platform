# Implementation Plan: One money screen

**Branch**: one branch into `staging` | **Date**: 2026-12-26 | **Spec**: [spec.md](spec.md)

**Input**: `specs/127-one-money-screen/spec.md` (issue #1806, backlog B-067).

## Summary

Payments ▸ Pay gains what only the Transfer form could do. The Transfer form, its section and the
wager dashboard are then deleted, Bridge becomes a Trade tab, and the old links redirect. The send
engine (`useTransfer`), the group-payment engine and the Bitcoin panel are not edited.

## Technical Context

**Language/Version**: React 18 + Vite (frontend only)

**Primary Dependencies**: none added; the lockfile is untouched

**Storage**: none added. The device's default mode (`fairwins_home_v1`) is unchanged

**Testing**: scoped Vitest; Cypress no-chain tier at both widths; the on-chain and passkey specs that
send money now drive Pay; screens captured at 1440, 1280, 1024, 768 and 390 px in both themes

**Constraints**: what a member signs does not change. No contract, gateway or fee change

## Design

### One form

`PayPanel` keeps its keypad, recipient field, note, scanner and confirm step. It adds a From control
over `useAccountSwitcher`, the switcher the header uses, so there is one list of accounts. The control
is rendered only when there is a choice.

### Parity

| Transfer could | Payments |
| :-- | :-- |
| Choose the account to send from | From control on Pay |
| Say that a vault payment is a proposal | Said under From and at the confirm; the button says Propose |
| Max | Max, under the asset. It is filled from the exact balance, not from the number shown |
| Show the fee before the confirm | Fee line under the asset, and on the confirm |
| Balance per asset, and hiding balances | In the asset picker, which already follows the privacy setting |
| Accept every decimal the asset has | Same limit on the keypad |
| Paste an amount | The keypad accepts a pasted number |
| Bitcoin, with its price and fee choice | Same panel, given the same price |
| Group payment (withdrawn, #1441) | Already on Pay, behind the same constant |
| Six wager types, My Wagers, words, scan | `WagerActions`, under the challenge form |
| Membership offer | `MembershipBanner`, in wager mode |

Dropped, with the reason:

| Item | Reason |
| :-- | :-- |
| "Open Challenge" and "Open Oracle Challenge" cards | The form above the list is that form |
| "Share Account" card | It is on the account button, and Request makes a payment code |
| Reading an address out of any scanned text | Pay reads a payment request or an address. A website link can carry a pool or token address, and paying one loses the money. Pay says that nothing was filled in |
| Welcome view for a visitor with no wallet | Payments works before a wallet is connected, and the landing page explains the product |

### URLs

The mode is a query value, and changing it replaces the history entry. A shared challenge
(`oc`, `code`), a pool link (`kind=pool`) and an activity notice (router state) each set the mode they
need. `LegacyTransferRedirect` runs before `WalletPage` mounts, so the retired tab never renders.

### Trade

Trade was hidden for a tenant without `swap`. Bridge and Wrap do not depend on that feature, so the
gate moves from the section to the Swap tab, and Trade opens on the first tab it has.

## Constitution Check

| Principle | Status | Reason |
| :-- | :-- | :-- |
| I. Security-first contracts | Pass | No change under `contracts/` |
| II. Test-first and coverage | Pass | Tests of deleted components are ported to what replaced them. The money paths keep their on-chain and passkey specs |
| III. Honest state | Pass | An unread balance has no Max and an unread membership offers nothing. Each redirect names a real place |
| IV. CI fails loudly | Pass | No gate changed |
| V. Accessible, consistent frontend | Pass | Axe on all three modes, and one name per control |

## Risks

- A redirect that dropped the query would lose a shared challenge. Tested in unit and in Cypress.
- A deep link that names an asset the account does not hold falls back to the default asset, which the
  picker shows by name.
