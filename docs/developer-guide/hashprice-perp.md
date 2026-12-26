# Hashprice — the ETC hashprice swap behind per-member accounts (spec 124)

The **Hashprice** view inside **Trade** (`/wallet?tab=trade&view=hashprice`) is a surface for
[HashPerp](https://github.com/chippr-robotics/hash_perp) v0.4.0: a cash-settled, non-expiring swap
on the Ethereum Classic **hashprice**, what one unit of hashrate earns per day, in the chain's own
coin. A long receives the index and a short pays it, so a miner can short to fix revenue.

HashPerp is one immutable contract with no owner, no upgrade path, no oracle and no token. It is
**unaudited research code**, and the view says so on every state.

> **Status.** The market is recorded on **Mordor (63)** only. The account factory is recorded on
> **no network**, so the shipped app shows the market read-only and says trading is not available.
> Nothing here is deployed on Ethereum Classic (61).

## Why the wrapper is an account, not a router

HashPerp keys every balance and position to `msg.sender` and has no `…For` function, approval or
signature path. A contract in front of it is therefore the owner of whatever it forwards.

A single router would own every member's positions under one HashPerp account. A close is executed
after the notice by whichever call next touches the market, and what it pays is added to the
owner's balance there. The amount is emitted, not stored. One balance for all members, moved in
blocks the router never sees: a custody ledger that cannot be reconciled on chain.

So each member gets **one trading account**: an immutable ERC-1167 clone of `HashPerpAccount`,
callable by that member only. The market's own ledger is then the member's ledger. Close proceeds,
margin taken back and the bounties the member's calls earn are all credited to the member's
account by construction.

| Contract | What it is | Upgradeable |
|---|---|---|
| `HashPerp` (external) | The market. Recorded as `hashPerp`. | No |
| `HashPerpAccount` | One member's account. Template recorded as `hashPerpAccountImpl`. | No |
| `HashPerpAccountFactory` | Creates accounts; terms of a NEW position. `hashPerpAccountFactory` / `…Impl`. | UUPS |

## Rules

1. **The account has no operator.** No rescue function, no recipient parameter, no upgrade path,
   and `owner` never changes. Coin leaves an account to its owner (`withdraw`, `sweep`) and, for
   the fee of a request to open, to the FeeRouter treasury. Adding any other exit creates the
   custody surface the design exists to avoid.
2. **The factory is read in one place: opening.** `openTerms(owner)` reverts when new positions
   are paused or the owner is screened, and returns the rate and treasury. Close, add and remove
   margin, deposit, poke and withdraw never read the factory. For an account that EXISTS, a
   pause, a broken FeeRouter, a reverting treasury or a hostile factory upgrade can stop or price
   its next position and nothing else. What the factory's roles are trusted with beyond that is
   stated under [What the admin is trusted with](#what-the-admin-is-trusted-with); do not shorten
   this rule to "an upgrade cannot touch member funds".
3. **The market address is in the template's code.** A clone cannot be pointed at another market,
   and `setAccountTemplate` refuses a template for a different one.
4. **The fee is `hashperp.open`, on entry only.** FeeRouter service, `ConfigOnly`, cap 250 bps,
   **rate 0 at launch**. fee = floor(notional × bps / 10 000), notional = ceil(size × index /
   1e18) at the index of the block that mines the request. The ACCOUNT computes the amount; the
   factory supplies a rate and a payee. The rate is bound by `MAX_FEE_BPS = 250` in the account's
   code and by the member's `maxFeeBps`. Zero rate or no treasury ⇒ no fee.
5. **The fee has TWO ceilings, and the second is an amount.** The member types a size in hashrate,
   not a notional, so the fee's base moves with the index between signature and inclusion. A rate
   ceiling alone therefore does not bound what is taken, unlike the spec-060 deposit wrappers
   whose base is the number the member typed. The account also takes `maxFee`, in wei, and reverts
   `FeeAboveMaximum` above it. The app passes the quoted fee plus 10% (`FEE_HEADROOM_PERCENT`) as
   `maxFee` and sends exactly that much for the fee, so the fee can never be made up out of the
   margin or the account's balance. The ticket states the ceiling in coin. What the fee does not
   use is credited to the account's balance.
6. **The quote comes from the router the FACTORY holds** (`readOpenFeeQuote`), not from this
   build's configured `feeRouter`. They can differ in the window around a repoint.
7. **Writes go through the account, never to HashPerp from the member's own address.** A position
   opened directly on HashPerp belongs to the wallet, is not listed here, and pays no fee.

## What the admin is trusted with

The factory is a UUPS proxy. `DEFAULT_ADMIN_ROLE` and `UPGRADER_ROLE` are held by the admin Safe.

| | An account that already exists | An account not yet created |
|---|---|---|
| Positions, margin, balance | Out of reach. No call path. | — |
| Exits | Out of reach. They never read the factory. | — |
| The next position | Can be refused (pause, screening) or priced, inside `MAX_FEE_BPS`, `maxFeeBps` and `maxFee`. | Same. |
| The account's code | Fixed: an immutable clone. | **Trusted.** `setAccountTemplate` and an upgrade decide it; only `hashPerp()` is checked. |
| Coin of the first open | — | **Trusted.** `createAccountAndOpen` passes `msg.value` through factory code. |
| Which address the app calls | On a device that has confirmed it: the remembered address, for as long as the account's own `owner()` names the member. A factory that later answers differently does not replace it; it stops NEW positions in the app. On a device that has not: **trusted**, `accountOf` is whatever the factory answers, used only after the address's own `owner()` names the member. | **Trusted**: `accountOf` is whatever the factory answers. |

A member can keep coin out of factory code altogether by calling `createAccount` and then
`requestOpen` on the account. The app uses the one-transaction path, because on a plain wallet the
other is a second signature; it is a choice of convenience, stated here so it is not mistaken for
a guarantee.

This is the same trust the pool factories carry for the clones they create. It is not "an upgrade
cannot touch member funds", and no document should say so. Narrowing the right-hand column (pin
the template the app accepts, by code hash, per release) is tracked in the backlog.

## Reads

Every read is three-state (`lib/hashperp/reads.js`, `lib/chains/chainReadResult.js`) on the
market's network, whatever network the wallet is on, through the spec-069 endpoint seam.

- `readMarket` — `getMarket`, `getParams`, `REQUEST_PRICE`, `MIN_SIZE`.
- `readTradingAccount` — `factory.accountOf(owner)`, the account's `balance()`, the wallet
  balance, and whether `openTerms` refuses (paused / screened). Anything else it throws is an
  unread answer, not a refusal. The factory is how an account is FOUND, not what is needed to use
  one, and two rules follow:
  1. **No address is used until the account itself names the member** as `owner()`. That holds for
     the factory's answer as much as for a remembered one. `owner()` is a fact about an immutable
     clone; `accountOf` is the factory's word. (It is not proof the address is one of OUR clones:
     any contract can answer `owner()`. Pinning the clone's code is B-026.)
  2. **A confirmed account is kept.** Once the factory has named an address and that address has
     named the member, the device remembers it (`hashperp_accounts` in `fw_global_prefs`: public
     addresses, device-only, not in the backup). From then on it is used for as long as it names
     the member. A factory that cannot be read sets `factoryUnread`; one that answers with nothing
     or with another address sets `factoryDisagrees`, and that answer never replaces the
     remembered address. Either way opening is not offered and every exit is.

  A member on a device that has not confirmed their account depends on the factory to find it.
- `readPositions` — HashPerp has no index by owner. Three steps, in order:
  1. The market's list is paged (`getPositions`) and filtered by the account, bounded at 500.
     **Every page is read at one block.** The market moves its last entry into the slot a close
     frees, so pages read at different blocks can miss a position or return it twice.
  2. Past the bound, the ACCOUNT's own `OpenRequested` log gives the numbers it ever requested
     (`scanLogs`, from the recorded deploy block, never from 0), and each is read by number:
     `getPosition(id)` for its owner and place in the list, then that one entry at the same block.
  3. Only when that log cannot be read whole up to the block the positions were read at is the
     list `partial`. The view then says so and offers **Find position** by number
     (`lookupPosition`), so an exit is never out of reach because a list is long.
- `readOpenFeeQuote` — see rule 6. Unread is `{ failed: true }` and blocks opening only.

A failed refresh replaces the figures with "could not be read". Old prices are not shown as
current ones.

## Writes

`hooks/useHashPerpTrade.js` decides who is acting first (vault, recovered or hardware account),
then asks `lib/chains/writeRail.js#resolveWriteRail`, which checks for a signer before it looks at
how the member logged in:

| Session | Rail |
|---|---|
| Vault (operate-as) | A proposal. The trading account belongs to the Safe. Needs an owner's signer. |
| Recovered or hardware account | That account's signer, on the market's network only. |
| Any session with a signer | Switch to the market's network at tap time, then send with an explicit gas limit. |
| No signer (passkey) | The passkey rail, only where the chain has a bundler. ETC and Mordor have none, so the seam's reason is stated in place of the button. |

**The position number.** A signer's receipt carries the account's `OpenRequested` log, and the
confirmation names the position from it ("Position requested (number 812)"). A proposal, a
submitted transaction and the passkey rail return no logs, and the confirmation then names none.

**Close sends only what the account lacks.** The market takes a request's price from the
account's balance after crediting what was sent, so `closeValue` sends `max(0, REQUEST_PRICE −
balance)`. A member whose wallet is empty can still close out of the balance; an unread balance
sends the whole price. So does a vault's close: a proposal executes later, against a balance
nobody can read now, and two proposed closes would otherwise count on the same coin. For a signer,
a second close sent before the first is mined is estimated against the balance the first will
spend; the estimate refuses it and nothing is lost.

**Gas.** Any call to HashPerp may also execute two due requests, take a reading and run an
accrual, in a block later than the one a node estimated against. `lib/hashperp/calls.js#gasLimit`
adds that headroom to the estimate (ported from hash_perp's own client). A call that would revert
is simulated first and refused with its reason.

**Outcomes.** A mined request is "requested", never "opened": it opens after the notice at the
index of that time. A request cannot be cancelled and has no price limit, and the ticket says so.

## The CREATE2 address

HashPerp is deployed through Arachnid's deterministic deployment proxy and its constructor reads
nothing from `msg.sender`, so its address on a network is a function of the factory, the salt and
the init code (bytecode ++ ABI-encoded parameters).

- `deployments/hashperp-create2.json` records those inputs per network.
- `scripts/deploy/lib/hashPerp.js#predictHashPerpAddress` derives the address;
  `npm run hashperp:predict -- --check` fails if a recorded address differs from the derived one.
- `frontend/src/config/hashPerp.js` carries the same inputs; `test/hashperp/Create2Record.test.js`
  holds the two together.

| Network | Address | State |
|---|---|---|
| Mordor (63) | `0x78F8f9de398516f1381DDefBFC367297Cc6FC737` | Deployed, block 17654482 |
| Ethereum Classic (61) | `0xebcDCca3B04e0F1c36639EE6878b2d9BDdDC2c68` | **Predicted. Nothing is deployed.** |

The ETC parameter set in hash_perp is a draft. A changed parameter is a changed address: re-derive
it, never edit it. **A derived address is not a deployment.** Code that reads or writes uses
`getContractAddressForChain('hashPerp', chainId)`, which is empty for 61 until a deployment record
says otherwise.

## Availability

- Tab shown iff the tenant enables `hashperp` AND `hashPerpChainIdFor(walletChainId)` names a
  network. That is the wallet's network where `hashPerp` is recorded there and the network is
  `selectable`; otherwise the build's cohort network that records it. One hook answers for the tab,
  the view and the drawer's search: `hooks/useHashPerpChainId.js`.
- So a mainnet build (staging and production) shows the tab to a wallet on Mordor and to nobody
  else today. It is one network's market on its own screen, named, and marked as a test network;
  nothing from it reaches a total. Estate reads, membership, the mini-app registry and screening
  stay cohort-bound and are not changed by this.
- Market recorded, factory not ⇒ read-only market and the reason.
- The drawer's search offers Hashprice under the same condition as the tab
  (`lib/nav/destinationAvailability.js`). The assistant's `find_in_app` is not told where the
  wallet is, so it answers for the build's cohort only.

## Testing

- `test/hashperp/HashPerpAccount.test.js`, `HashPerpAccountFactory.test.js` — unit, against
  `MockHashPerp`.
- `test/hashperp/HashPerpAccount.integration.test.js` — the REAL market: deploys
  `fixtures/HashPerpHarness.json` (hash_perp's own harness, compiled at 0.8.28 / shanghai, with a
  settable difficulty) and runs open → notice → execute → close → withdraw through an account.
- `test/upgradeable/HashPerpAccountFactory.upgrade.test.js`, `test/hashperp/FrontendAbiParity.test.js`.
- `contracts/test/HashPerpAccountFuzzTest.sol` — Medusa properties.
- `frontend/src/test/hashperp/` — math, errors, reads, calls, the trade hook, the view (with axe).
- `scripts/ui/capture-hashprice.mjs` — screenshots; record in
  `specs/124-hashprice-perp/screenshots/README.md`.

HashPerp itself is not compiled by this repo (0.8.28 / `shanghai` against 0.8.24 / `paris`).
`contracts/hashperp/IHashPerp.sol` is the only Solidity held about it.

## Not in this feature

- On-chain Cypress coverage of the money-path flows (matrix rows `absent`, #1781). Required
  before the flows are offered on a network whose coin has value.
- Keeper tooling (liquidations, a readings bot), a subgraph entity, a gateway module.
- An amendment to the legal texts, which describe perps as third-party venues.
- A FinOps collector: `hashperp.open` is catalogued `planned` (native coin, no `FeeCharged`).

See `docs/runbooks/hashperp-operations.md` and `specs/124-hashprice-perp/`.
