# HashPerp operations (spec 124)

Operator steps for the HashPerp account layer. Background:
`docs/developer-guide/hashprice-perp.md`.

Nothing here is run by CI or by an agent. Deployments use the floppy keystore flow.

## What can and cannot be done

| Action | Role | Effect |
|---|---|---|
| Pause / unpause new positions | `GUARDIAN_ROLE` on the factory | Stops `requestOpen` and `createAccountAndOpen`. Exits unaffected. |
| Set the rate | `FEE_ADMIN_ROLE` on the FeeRouter | `setFeeBps(keccak256("hashperp.open"), bps)`, ≤ 250. |
| Set the treasury | FeeRouter admin | Where the fee is sent. Zero ⇒ no fee is taken. |
| Repoint FeeRouter / sanctions guard | `DEFAULT_ADMIN_ROLE` on the factory | The terms of new positions. Existing positions and balances unaffected. |
| Change the account template | `DEFAULT_ADMIN_ROLE` on the factory | **Decides the code of every account created afterwards.** Only `hashPerp()` is checked on chain. Existing accounts unaffected. |
| Upgrade the factory | `UPGRADER_ROLE` | **Trusted with the coin of a first open** (`createAccountAndOpen` passes it through factory code), with the code of accounts created afterwards, and with what `accountOf` answers. Existing accounts: next-position terms on chain. In the app, a member on a device that has not yet confirmed their account also finds it through `accountOf`; a device that has keeps its own record and shows the account, without the ticket, when the factory disagrees. |
| Move a member's margin, close their position, change an account's owner | **nobody** | There is no such function. |

A pause never traps value. Do not describe it to members as "trading paused": closing, margin and
withdrawal keep working.

**A template change or an upgrade is a custody event for accounts that do not exist yet.** Treat
either like a contract deployment: review the new code, simulate the Safe transaction, and say what
changed. An account that already exists is an immutable clone of the template it was created from
and is not affected. `docs/developer-guide/hashprice-perp.md` § "What the admin is trusted with"
is the full statement.

## Before any non-zero rate

1. Read `treasury()` and the holders of `DEFAULT_ADMIN_ROLE` / `FEE_ADMIN_ROLE` on the network's
   FeeRouter. On Mordor these have not been verified from the build environment.
2. Confirm the treasury accepts native coin. A treasury that reverts stops every new position
   until it is changed.
3. The legal texts must cover a FairWins-fronted perp before the rate is non-zero on a network
   whose coin has value.

## Deploy the account layer on Mordor

Prerequisites: `contracts.feeRouter` and `contracts.sanctionsGuard` recorded for the network (they
are), HashPerp at the recorded address.

```bash
npm run hashperp:predict -- --check                       # recorded == derived, or stop
DRY_RUN=true npm run deploy:hashperp:accounts -- --network mordor
npm run deploy:hashperp:accounts -- --network mordor      # floppy keystore
npm run sync:frontend-contracts
npm run check:storage-layout
```

The script:

- resolves the market: the recorded address must equal the CREATE2-derived one;
- deploys the account template deterministically (`FairWins-P2P-v2.0-HashPerpAccount`) with the
  market as its only constructor argument;
- deploys the factory behind a UUPS proxy, admin = the network's Safe (`HASHPERP_ADMIN` overrides);
- registers `hashperp.open` (cap 250, `ConfigOnly`) if the deployer holds the FeeRouter admin
  role, otherwise prints the calldata for the Safe. It never sets a rate;
- records `hashPerpAccountFactory`, `hashPerpAccountFactoryImpl`, `hashPerpAccountImpl` and the
  factory's deploy block.

After the sync, the app offers trading on Mordor. Open one small position end to end before
announcing it: request, wait the notice (300 blocks), execute, request close, wait, withdraw.

## Ethereum Classic

Not deployable today. In order:

1. Final ETC parameter set in hash_perp. If it differs from the draft, re-derive: update
   `deployments/hashperp-create2.json` (`initCodeHash`, `address`, `params`) and
   `frontend/src/config/hashPerp.js` from hash_perp's own `create2-deploy.js` plan. Never edit an
   address by hand; `hashperp:predict -- --check` and `Create2Record.test.js` must pass.
2. HashPerp deployed there (hash_perp's script), then recorded: `contracts.hashPerp` and
   `deployBlocks.hashPerp` in `deployments/etc-chain61-v2.json`, and status `deployed` in the
   CREATE2 record.
3. A FeeRouter and a SanctionsGuard on ETC. Neither exists.
4. The legal amendment and on-chain e2e coverage (#1781).
5. `deploy:hashperp:accounts --network etc`, sync.

## Incidents

- **New positions failing for everyone**: read `factory.openTerms(<any address>)`. `EnforcedPause`
  ⇒ paused. A revert from the router ⇒ the FeeRouter is unreadable; repoint with `setFeeRouter` or
  fix the router. `TreasuryTransferFailed` in a member's transaction ⇒ the treasury refuses coin;
  `FeeRouter.setTreasury`.
- **A member cannot withdraw**: `OwnerTransferFailed` means the owner is a contract that refuses
  native coin. The balance is still on HashPerp under the account. Nothing an operator can do, by
  design; the owner must be able to receive coin.
- **The market itself misbehaves**: HashPerp has no owner and no pause. Pause NEW positions on the
  factory and tell members; existing positions can only be closed by their owners.
- **`FeeAboveMaximum` in a member's transaction**: the index rose more than 10% between the quote
  and inclusion, so the fee would have exceeded the ceiling the member agreed to. Nothing was
  charged. The member requests again at the new index. This is the control working.
- **A member says a position is missing from the list**: the list is complete unless the view says
  it "may be missing positions". In that state they can find it by its number (in the request's
  confirmation, or the `OpenRequested` event of their trading account). The position is theirs
  either way: `HashPerp.getPosition(id).owner` is their trading account.
- **The factory cannot be read or misanswers**: members whose device has already confirmed their
  account keep closing, margin and withdrawal in the app, and are told a new position cannot be
  requested. Others can call their account directly; its address is in their `AccountCreated`
  event.
- **Never record a second factory for the same market without a migration plan.** A new factory
  answers `accountOf` with nothing for every existing member. Devices that remember an account
  keep showing it with exits only; other devices show no account at all, and a first open there
  creates a SECOND account for the same member under the new factory.
- **Requests not executing**: requests are executed by whoever next calls the market. Any member
  can use "Execute due requests" in the view (it pays a bounty into their account), or anyone can
  call `poke` on HashPerp directly.
