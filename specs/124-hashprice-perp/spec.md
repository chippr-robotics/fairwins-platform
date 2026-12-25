# Feature Specification: HashPerp — the ETC hashprice swap in Trade, behind a fee wrapper

**Feature Branch**: `124-hashprice-perp`

**Created**: 2026-12-25

**Status**: Reserved. Spec skeleton only; `/speckit-plan` and `/speckit-tasks` follow in the
feature PR.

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

## Requirements *(draft — finalised in the feature PR)*

- **FR-001**: Writes from the app go through the member's account, never to HashPerp directly.
- **FR-002**: The account is callable by its member only. No role, on any contract, can move a
  member's margin, positions or balance.
- **FR-003**: The fee is read from the FeeRouter, disclosed before signature, bounded by the
  member's `maxFeeBps` and by a cap in the account's code; zero ⇒ no fee line; unreadable ⇒
  "could not be confirmed".
- **FR-004**: A pause stops new positions only. Close, margin, and withdraw keep working.
- **FR-005**: Every figure is a chain read in one of three states; an unreadable read is never a
  zero.
- **FR-006**: The ETC address is derived from the parameter set and treated as not deployed until
  code exists at it.

## Tracking

Part of #1781
