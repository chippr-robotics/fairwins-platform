# Feature Specification: HashPerp — the ETC hashprice swap in Trade, behind a fee wrapper

**Feature Branch**: `124-hashprice-perp`

**Created**: 2026-12-25

**Status**: Implemented on Mordor's terms (contracts, deploy script, UI). Not deployed: the
account factory is recorded on no network yet, so the shipped app reads the market and says trading
is not available.

**Input**: "We need to add a ux for hash_perp into the fairwins platform. the contracts should have
a fee wrapper in front of the bare contracts. this section must match the look and feel of the
existing app. the contract is only deployed on mordor currently using create 2, it is assumed the
mainnet etc will have an address based on its parameters."

## Problem statement

HashPerp (chippr-robotics/hash_perp, v0.4.0) is a cash-settled, non-expiring swap on the Ethereum
Classic **hashprice**: what one unit of hashrate earns per day, in the chain's own coin. A miner
shorts it to fix revenue; anyone else can take the other side. It is one immutable contract with
no owner, no upgrade path, no oracle and no token, deployed through CREATE2 on Mordor (63) at
`0x78F8f9de398516f1381DDefBFC367297Cc6FC737`.

FairWins already serves ETC and Mordor members (wager pools, custody, wrap). It has no surface for
this market, and the market has two properties that decide the shape of one:

1. **Every position is keyed to `msg.sender`, and nothing can act for another account.** There is
   no `…For` twin and no approval. A contract "in front" of HashPerp is therefore the position's
   owner as far as HashPerp can tell.
2. **The contract keeps nothing.** There is no fee between positions and no place to configure
   one. A platform fee has to be taken before value reaches it.

## What "a fee wrapper in front" has to mean here

A single pooled router would hold every member's positions and margin under one HashPerp account.
What a close pays is credited to that one balance by whoever executes the request, in a block the
router does not see, and the amount is not stored afterwards. A pooled wrapper could not say whose
money it holds. That is custody with an unreconcilable ledger, and it is refused.

The wrapper is instead **one trading account per member**: a minimal, immutable clone that only
its member can call, that forwards to HashPerp, and that takes the platform fee on the way in.
Everything HashPerp credits to the account — close proceeds, margin taken back, the bounties its
calls earn — is that member's by construction. No FairWins role can move it.

## Scope

- **Contracts** (`contracts/hashperp/`): the per-member account, its factory, and the interface to
  HashPerp. Fee from the spec-060 `FeeRouter` (one new service, **rate 0 at launch**), bound by a
  hard cap in the account's own code and by the member's `maxFeeBps`.
- **Frontend**: a **Hashprice** view inside Trade — market, ticket, positions and account — in the
  app's existing components and brand tokens.
- **Networks**: Mordor (63) now. On Ethereum Classic (61) the market's address is the CREATE2
  address of the ETC parameter set; the app derives it and states that nothing is deployed there
  until code is.

## Out of scope

- Keeper tooling: liquidations and a readings bot.
- Relayed (gasless) intents and passkey UserOps: ETC and Mordor have no bundler, and the fee and
  margin are native coin.
- A subgraph entity or a relay-gateway module. Every figure is a chain read.
- Any change to HashPerp itself.

## User Scenarios & Testing *(mandatory)*

### User Story 1: See the market (Priority: P1)

As a member, I open Trade ▸ Hashprice and see the index, the mark, the funding rate, open interest
on each side, and whether the index is ready, on the network the market lives on, whatever network
my wallet is on.

**Independent Test**: On the no-chain tier, with reads stubbed, the view renders each figure from
the read; with the read failing it says the market could not be read and shows no zero.

### User Story 2: Request a position, having seen what it costs (Priority: P1)

As a member, I choose long or short, a size and a margin. Before I sign I see the notional, the
initial margin required, the price of a request, the platform fee (or no fee line when it is
zero), and that the position opens after the notice at the index of that time.

**Independent Test**: On the on-chain tier, a request through the member's account is mined, the
fee reaches the treasury, and the position is listed as waiting out its notice.

### User Story 3: Manage and leave (Priority: P1)

As a member, I add or remove margin, request a close, and withdraw what my account holds to my
wallet. A pause on new positions never stops any of these.

### User Story 4: A network without the market says so (Priority: P2)

As a member on a build or a wallet network where the market or the wrapper is not deployed, I am
told which is missing and offered nothing that would throw.

## Requirements

### Custody and authority

- **FR-001**: Writes from the app go through the member's account, never to HashPerp directly. The
  app holds no ABI path that sends a member's coin to HashPerp from the member's own address.
- **FR-002**: The account is callable by its member only. No role, on any contract, can move a
  member's margin, positions or balance. The account has no operator, no rescue function, no
  recipient parameter and no upgrade path; `owner` is set once and never changes.
- **FR-003**: Coin leaves an account to two addresses only: its owner (`withdraw`, `sweep`) and,
  for the fee of a request to open, the FeeRouter's treasury.
- **FR-004**: For an account that exists, a pause, sanctions screening, an unreadable or hostile
  FeeRouter, and any upgrade of the factory can stop or price its NEXT position and nothing else.
  Close, add and remove margin, deposit, poke and withdraw never read the factory.
- **FR-004a**: The factory's admin and upgrader are trusted with three things, and the documents
  say so: the code of every account created after a template change or an upgrade; the coin of a
  first open, which passes through the factory in the same transaction; and the address the
  factory names as a member's account. (Amended after review: the first draft said an upgrade
  could affect new positions only "within the cap", which was true of existing accounts only.)
- **FR-005**: One account per member address per factory. The factory records `accountOf` and
  `ownerOfAccount`; it holds no coin and has no call into an account after initialisation.

### Fee

- **FR-006**: The fee is the FeeRouter service `hashperp.open` (`ConfigOnly`, cap 250 bps, rate 0
  at launch). It is charged on a request to open and on nothing else: not on close, margin,
  deposit or withdrawal.
- **FR-007**: fee = floor(notional × bps / 10 000), notional = ceil(size × index / 1e18), the index
  HashPerp itself reads in that block. The ACCOUNT computes the amount; the factory supplies a rate
  and a payee, never an amount.
- **FR-008**: The rate is bound twice in the account's own code: by `MAX_FEE_BPS = 250`, whatever a
  router reports, and by the member's `maxFeeBps`. A rate of zero or an unset treasury means no
  fee is taken and the event reports no rate and no payee.
- **FR-008a**: The AMOUNT is bound by the member's `maxFee`, in wei. The fee's base is size × index
  at inclusion, so a rate ceiling does not bound the amount; a fee above `maxFee` reverts and
  takes nothing. (Added after review.)
- **FR-009**: The app shows the rate, the amount at the index now and the most the fee can come to
  before signature; passes the quoted rate as `maxFeeBps` and that ceiling as `maxFee`; draws no
  fee line when the rate is zero; and says the fee "could not be confirmed" when the rate cannot
  be read (and offers no submit).
- **FR-010**: The fee is paid in the chain's native coin from the value sent with the request. The
  app sends exactly `maxFee` for it, so the fee cannot be made up from margin or from the
  account's balance at the market.

### Reads and honesty

- **FR-011**: Every figure is a chain read in one of three states (read, not deployed, unreadable).
  An unreadable figure is a sentence and a retry, never a zero.
- **FR-012**: The view reads the market on the network it lives on, whatever network the wallet is
  on, through the member's own RPC endpoints (spec 069).
- **FR-013**: The view states what HashPerp is: unaudited research code, an immutable contract with
  no owner, a position that opens and closes after a notice at the index of that time, and coin on
  a test network that has no value.
- **FR-014**: The ETC address is derived from the recorded CREATE2 inputs. The app treats it as not
  deployed until a deployment record says otherwise, and the deploy script refuses a recorded
  address that differs from the derived one.

### Availability

- **FR-015**: The Hashprice tab is offered only where the tenant enables `hashperp` AND the market
  is recorded on the network the view would show. That network is the one the wallet is on, where
  the market is recorded there and the app lets a member select that network; otherwise it is the
  build's cohort network that records the market. (Amended 2026-12-26. The first version asked the
  cohort only, so a mainnet build had no tab on any network, including for a member whose wallet
  was on Mordor, where the market is. A mainnet build still shows no tab on its own networks until
  Ethereum Classic is recorded.)
- **FR-015a**: The view shows one network's market, names that network, and says when it is a test
  network. It adds nothing to a total and is shown beside no other network's figures, so following
  the wallet onto a test network in a mainnet build is not a read across the testnet/mainnet
  boundary (constitution III). A member on a network without the market is never shown another
  cohort's market.
- **FR-015b**: Search offers the Hashprice destination under the same condition as the tab. A
  result for a tab that is not there is a link to Swap.
- **FR-016**: Where the market is recorded and the account factory is not, the market is shown
  read-only with the reason. Nothing that would throw is offered.
- **FR-017**: A member whose session cannot sign on the market's network (a passkey account: ETC and
  Mordor have no bundler) is told so before any button, with the way out.

## Key entities

- **Market**: HashPerp at a recorded address on one network; index, mark, funding, open interest,
  request price, notice.
- **Account**: the member's clone; its HashPerp balance; its positions and pending requests.
- **Request**: a binding instruction to open or close, executed after the notice by whoever next
  calls the market.
- **Open terms**: rate and treasury for a new position, or a refusal (paused, screened).

## Edge cases

- The index moves between the quote and inclusion, and the fee amount with it. `maxFeeBps` bounds
  the rate and `maxFee` the amount (the quote plus 10%). Inside that, what is not used stays in the
  account's balance; past it the request reverts.
- The market holds more positions than the app pages through. The account's own log of its
  requests completes the list; if that cannot be read, the list says it may be missing positions
  and one can be found by its number.
- The factory cannot be read. A member whose account this device has already confirmed keeps every
  exit; opening is not offered.
- The member's wallet is empty and the account's balance at the market covers a request's price.
  Closing sends nothing from the wallet.
- A request to open cannot be cancelled on HashPerp. The app says so before signature.
- The owner is a contract that refuses coin: `withdraw` reverts and the balance stays on HashPerp.
- Coin forced into an account (`selfdestruct`): never blocks a call; `sweep` returns it to the owner.
- The treasury reverts: new positions stop until `FeeRouter.setTreasury`; exits are unaffected.
- A member listed by the sanctions guard after opening can still close and withdraw. Screening is
  on entry only, by design.
- HashPerp has no index by owner: positions are found by scanning `getPositions` in pages.

## Success criteria

- **SC-001**: On the local chain, a member's first request (account created and position requested
  in one transaction) is mined, the fee computed from the on-chain index reaches the treasury to
  the wei, and the account holds no coin afterwards.
- **SC-002**: With the factory paused and the FeeRouter replaced by one that reverts, every exit
  path (close, remove margin, withdraw) still succeeds in the test suite.
- **SC-003**: No address other than the owner can make any state-changing call on an account
  (fuzzed).
- **SC-004**: `predict-hashperp --check` derives both recorded addresses from the recorded inputs,
  and the frontend's own derivation agrees.
- **SC-005**: With reads failing, the view renders no numeral where a figure would be.

## Assumptions

- The ETC parameter set in hash_perp is a draft. If it changes, the ETC address changes; the record
  is re-derived, never edited.
- Ethereum Classic has no FeeRouter recorded today. Deploying one there is a prerequisite of the
  account factory on ETC and is outside this feature.
- The legal texts describe perps as third-party venues the app links out to. They are not amended
  here and must be before this is offered on a network whose coin has value.

## Tracking

Part of #1781
