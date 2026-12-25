# Impact analysis: HashPerp trading accounts (keel, before implementation)

New code only. No live proxy, facet, EIP-712 struct or recorded deployment runs this logic.
Contracts: `HashPerpAccount` (immutable ERC-1167 clone, one per member) and
`HashPerpAccountFactory` (UUPS). HashPerp itself is immutable and has no owner.

## Value flows

| Path | From → to | Who can start it | Needs the factory? |
|---|---|---|---|
| Open | member → HashPerp (credited to the account) + fee → treasury | owner (or factory, once, at creation) | yes: pause, screen, rate, treasury |
| Close, add margin, deposit | member → HashPerp (credited to the account) | owner | no |
| Remove margin, poke, close proceeds, bounties | HashPerp ledger → the account's HashPerp balance | owner; proceeds arrive whoever executes | no |
| Withdraw | HashPerp → account → owner, one transaction | owner | no |
| Sweep (forced coin) | account → owner | owner | no |

There is no refund or claim path to add: a request to open cannot be cancelled on HashPerp, and
close proceeds land in the account's balance without any call from the member.

## Checks-effects-interactions and external calls

| Function | External calls, in order | Target chosen by |
|---|---|---|
| `requestOpen` / `initializeAndOpen` | `factory.openTerms` (view), `HASH_PERP.getIndex` (view), `HASH_PERP.requestOpen{value}`, `treasury.call{value: fee}` | factory: fixed at init; HashPerp: template code; treasury: FeeRouter, read live |
| `requestClose`, `addMargin`, `removeMargin`, `deposit`, `poke` | the one HashPerp call | template code |
| `withdraw` | `HASH_PERP.withdraw`, `owner.call{value}` | template code; owner fixed at init |
| `sweep` | `owner.call{value}` | owner fixed at init |
| factory `createAccount*` | the new clone only, after `accountOf`/`ownerOfAccount` are written | template: DEFAULT_ADMIN |

The account writes no state after initialisation, so there is no effect to order after a call. The
fee is computed by the ACCOUNT from the rate, so a hostile router cannot quote an amount.

## Reentrancy

- HashPerp → `receive()`: during `withdraw` only. `receive` checks the sender and does nothing else.
- Treasury `call`: comes after the position exists. Re-entry needs `msg.sender == owner`; if the
  treasury IS the owner, `nonReentrant` stops it.
- Owner `call`: `nonReentrant`. HashPerp has already debited the balance.
- `initializeAndOpen` calls the treasury while `Initializable` is initialising. A nested
  `initialize` reverts `InvalidInitialization`. The guard must be entered AFTER
  `__ReentrancyGuard_init`, which resets it, so it sits on the internal open function.

## Hostile or upgraded factory

Can, for an EXISTING account: refuse new positions; raise the rate up to
min(250 bps, the member's `maxFeeBps`), never past `maxFee` wei; choose the treasury. Cannot: withdraw, close, change the
owner, the market or the code, or stop any exit. For an account created AFTER the change it is
trusted completely: it chooses the code (only `hashPerp()` is checked), and upgraded code could
keep the `msg.value` of `createAccountAndOpen`. `accountOf` is its word. Both roles belong on the
admin multisig.

## Hostile treasury

Can revert, burn gas, or force coin back (`ResidualFunds`): each stops new positions only, and is
fixed with `FeeRouter.setTreasury`. It receives the fee and nothing else.

## Forced coin

`receive` refuses everyone but HashPerp, but `selfdestruct` and block rewards bypass it. Residual
checks compare with the balance before the call, so forced coin cannot block a member; `sweep`
returns it to the owner.

## Factory storage (append-only)

`accountTemplate`, `hashPerp`, `feeRouter`, `sanctionsGuard`, `accountOf`, `ownerOfAccount`, then
`__gap[44]`. OZ bases use ERC-7201 namespaces; `UUPSManaged` has its own 50-slot gap.

## Points on the interface

1. The fee must come from `msg.value`; it cannot be paid from the HashPerp balance. The app must
   send at least the fee even when the balance covers margin and request price.
2. The index can move between quote and inclusion, and the fee with it. `maxFeeBps` bounds only the
   rate, and a larger fee would be made up from the account's HashPerp balance. Fixed after review:
   `maxFee` bounds the amount in wei (`FeeAboveMaximum`), checked only when a fee applies.
3. `owner` can never change and `withdraw` has no recipient. A contract wallet that refuses native
   coin cannot withdraw until it accepts coin. The funds stay on HashPerp and are not lost.
4. When no fee applies, `OpenRequested` reports `feeBps = 0`, `fee = 0`, `treasury = address(0)`.
5. Sanctions screening is on opening only. A member listed later can always exit, by design.
6. The template is public code: anyone can clone it with their own factory and pay no fee. HashPerp
   is open to all, so nothing is lost; `ownerOfAccount` says which accounts are ours.
