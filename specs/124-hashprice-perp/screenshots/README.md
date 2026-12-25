# Screenshots: Trade ▸ Hashprice (spec 124)

Captured by `scripts/ui/capture-hashprice.mjs` (actor-critic loop) against the dev server in the
testnet cohort (`VITE_NETWORK_ID=63`). Every figure is a real read by the app against a loopback
stub of Mordor, ABI-encoded from the shipped `frontend/src/abis/HashPerp.js`, routed there by the
spec-069 member RPC override. The wallet is an EIP-6963 mock.

**One thing is posed.** The committed config records no account factory on any network, so the
trading states cannot exist in the shipped app yet. For the scenarios marked *posed* the harness
rewrites the dev server's `config/contracts.js` RESPONSE (never the file) to carry a stand-in
factory address on Mordor. The other scenarios run on the config exactly as committed, and
`readonly-market-*` is what a member sees today.

Matrix: each scenario × {desktop 1280×900, mobile 390×844} × {light, dark} = 44 shots.
File names are `<scenario>-<size>-<theme>.png`.

| Scenario | Config | Shows |
|---|---|---|
| `readonly-market` | committed | Market tiles and the "not available yet" notice. No ticket, no button. |
| `market-unreadable` | committed | The RPC answers 503: a sentence and a retry, no figure anywhere. |
| `index-not-ready` | committed | 1 of 15 readings: "Last index", "not current", "needs 3 readings". |
| `ticket-empty` | posed | The ticket before input; totals are "—", the button is disabled with the reason. |
| `ticket-no-fee` | posed | Rate 0 (the launch rate): no fee line; total = margin + request price. |
| `ticket-with-fee` | posed | Rate 50 bps: fee line at the index now, fee allowance line, total including both, and the most the fee can come to. |
| `account-positions` | posed | Account balance; one closing, one active, one waiting position; due requests. |
| `sheet-close` | posed | The close sheet (full viewport): notice, no platform fee, and that nothing is sent from the wallet because the account's balance covers the request. |
| `sheet-withdraw` | posed | The withdraw sheet (full viewport): balance, amount, disabled until typed. |
| `positions-partial` | posed | A market of 900 positions whose log cannot be read: the list says it may be missing positions and offers lookup by number. |
| `ticket-wallet-elsewhere` | posed | Wallet on Amoy: the switch is disclosed above the button. |

## Rounds

**Round 1** (40 shots). Findings, all fixed:

1. The "not available yet" notice carried `--border-strong`, heavier than every card around it,
   and read as a focused control. Now `--border-color`.
2. The withdraw sheet asked for an amount without stating the balance it draws on. It now states
   it. The margin and close sheets did not say which position they act on; they now name the
   direction, the id and the margin.
3. Position rows showed no id, so a row could not be matched to the explorer or to a sheet. Added.
4. Six tiles laid out four and two on desktop. Three across from 640 px.

**Round 2** (40 shots, whole matrix). No findings.

**Round 3** (44 shots, whole matrix), after the review changed three surfaces: the ticket states
the most the fee can come to, the close sheet sends only what the account's balance lacks, and a
list that may be missing positions offers lookup by number. One finding, fixed: the "Find
position" button sat on the label's line, above its input, because the quiet button aligns itself
to the start everywhere else. It now sits on the input's line at the input's height.

**Round 4** (44 shots, whole matrix). No findings.

**Round 5** (44 shots, whole matrix), after the second review pass reworded the partial-list
notice (it says where the position number is) and made the app ask an account who owns it before
using it; the stub chain answers that call. No findings. `account-positions` shows a long that
would fall below maintenance if the index RISES: it is 70% matched against an 85% maintenance
ratio, so its requirement grows faster than its gain. That is the arithmetic, not a display fault.

## Not photographed

- **No wallet connected.** `/wallet` does not render this view without a connection.
- **Passkey and vault sessions.** The refusal text is covered by
  `frontend/src/test/hashperp/useHashPerpTrade.test.jsx`; a real passkey or Safe session cannot be
  fabricated honestly here.
- **A mined transaction.** The stub chain cannot mine. The transactions are covered against the
  real HashPerp bytecode in `test/hashperp/HashPerpAccount.integration.test.js`.
- **Live Mordor.** Its RPC is not reachable from the build environment.

The mobile element shots include the app's fixed bottom navigation where it overlaps the tall
capture; that is the capture method, not the layout.
