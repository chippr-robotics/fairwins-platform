# Payments: Pay / Request / Wager (specs 058 + 127)

**Payments** (`/app`, `HomeScreen.jsx`) is the one place to send, request and wager.
Its three modes share one layout (amount hero + `AmountKeypad` + note + one
primary action):

| Mode | Component | What it does |
| --- | --- | --- |
| `pay` (default) | `components/fairwins/PayPanel.jsx` | Send value via the existing `useTransfer` engine |
| `request` | `components/fairwins/RequestPanel.jsx` | Generate an EIP-681 payment-request QR |
| `wager` | `components/fairwins/CreateChallengePanel.jsx` | The spec-053 create-a-challenge view, with `WagerActions.jsx` under it |

All three panels stay **mounted** while the home is open; the inactive two get
the `hidden` attribute, so each mode's draft survives switching (FR-015). The
switcher is `SectionIconNav` (mobile bottom bar; glyphs `arrowOut` /
`arrowIn` / `headToHead` in `NavIcon.jsx`) and a `PillSelect` row on larger
viewports. The wager-only extras (`MembershipBanner`, `WagerActions`, the
Polymarket ticker) render only in wager mode, and a tenant without the `wagers`
feature has no wager mode.

## The mode is in the URL (spec 127)

`/app?mode=pay|request|wager`. A missing or unknown mode opens the device
preference. Changing mode **replaces** the history entry, so Back leaves
Payments instead of stepping through modes. Build these links with
`homeModePath` and its constants in `config/appNav.js` (`PAY_PATH`,
`WAGERS_PATH`), and a link to one asset with `payAssetPath(chainId, symbol)`:
Pay starts on that asset if the account holds it, and otherwise on the default.

## What replaced Transfer (spec 127)

There is one send form. The second one (`TransferForm`, under
`/wallet?tab=paytransfer`) is deleted, and Pay does what only it could do:

- **From** (`components/ui/AccountSelect.jsx` over `useAccountSwitcher`), shown
  only when there is a choice. A vault says before and at the confirm that
  sending creates a proposal, and its button says **Propose**.
- **Max** fills the whole balance from its exact decimal string, `exactBalance` on the option
  (`lib/format/amount.js#maxAmountString`). The numeric `balance` beside it is for display: a float
  can already be more than the account holds. It is disabled while the balance is
  unread.
- The fee line is shown before the confirm as well as on it.

`components/nav/LegacyMoneyRedirects.jsx` sends the old links to the new
places with the rest of their query and their router state. A shared challenge
carries its four words in the query, so a redirect that dropped it would lose
the challenge.

## The one rule that matters

**No new value-movement path.** Pay submits exclusively through
`hooks/useTransfer.js` — the app's one send engine —
inheriting passkey UserOps (incl. spec-050 sponsorship), EIP-3009 gasless
stablecoin with self-submit fallback, vault proposals, screening, and the
honest lifecycle. Never route home payments through the wager escrow or a
bespoke send path (spec 058 FR-018).

## Payment-request URIs

`lib/payments/paymentRequest.js` (pure functions, unit-tested round-trip):

- `buildPaymentRequestUri({ chainId, to, kind, tokenAddress, decimals, amount, note })`
  - stable: `ethereum:<token>@<chainId>/transfer?address=<to>&uint256=<units>[&message=<note>]`
  - native: `ethereum:<to>@<chainId>?value=<units>[&message=<note>]`
  - `message` is an additive param: third-party wallets ignore it, FairWins
    reads it. The note is ALSO displayed as plain text beside the QR.
- `parsePaymentRequest(text)` — accepts full EIP-681 (both forms, `@chainId`
  decimal/hex, `pay-` prefix), bare `ethereum:<address>`, and raw `0x…`
  addresses; returns `null` for anything else. Malformed numeric params
  degrade to an address-only prefill — never a wrong amount.

Pay-side scan obligations (implemented in `PayPanel`):

- chainId ≠ connected network → a "Switch to X to pay this request"
  affordance replaces Pay; nothing is sent cross-network silently (FR-016).
- token ≠ that network's stablecoin → error, **no partial prefill** (never a
  wrong-asset send).

`lib/addressBook/scanAddress.js` (regex-only address extraction) is untouched
and keeps its existing callers; new payment-aware scanning uses this module.

## Preferences

`utils/homePreference.js`, localStorage key **`fairwins_home_v1`**:
`{ defaultMode: 'pay'|'request'|'wager', defaultCurrencyKind: 'stable'|'native' }`.
Device-scoped (works before connect), graceful fallbacks, `subscribe()` pub/sub.
Currency is stored as a **kind**, never a symbol — the UI resolves the real
per-network symbol via `useChainTokens()` (USDC on Polygon/Ethereum/Amoy/
Sepolia, USC on ETC/Mordor). The settings UI is
`components/account/HomePreferencesPanel.jsx` (WalletPage → Settings → Home screen card).

## Tests

- `lib/payments/__tests__/paymentRequest.test.js` — URI build/parse + round trip
- `utils/__tests__/homePreference.test.js` — storage contract
- `src/test/PayPanel.test.jsx`, `RequestPanel.test.jsx`,
  `paymentRequestRoundTrip.test.jsx`, `HomeScreen.test.jsx` — behavior
- `src/test/home.axe.test.jsx` — WCAG 2.1 AA
- `src/test/nav/legacyMoneyRedirects.test.jsx` — the old links
- `cypress/e2e/fast/23-home-modes.cy.js` — E2E smoke

Spec artifacts: `specs/058-send-request-home/`, `specs/127-one-money-screen/`.
