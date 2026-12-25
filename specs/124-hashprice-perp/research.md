# Research: spec 124

Findings that decided the design. Each was read from source or reproduced; none is from memory.

## R1. HashPerp cannot be acted on for someone else

`contracts/HashPerp.sol` (v0.4.0, commit c69fa88): `marginBalance[msg.sender]`, positions carry
`owner = msg.sender`, `withdraw(amount)` pays `msg.sender`. No `…For` function, no approval, no
signature path. **Consequence**: any forwarding contract owns what it forwards.

## R2. A shared router cannot keep books

A request to close is executed after `noticeBlocks` by whichever call next touches the market, and
the proceeds are added to the owner's `marginBalance` there. The amount is emitted, not stored.
With one router as the owner of every position, that balance is one number for all members, moved
in blocks the router never sees. Attribution would need an off-chain indexer deciding who owns
what: custody on trust. **Rejected.** One clone per member makes the market's own ledger the
member's ledger.

## R3. Every call can earn bounties and execute other people's requests

Each state-changing call executes up to two due requests and may take a reading, crediting
`executionBounty` / `readingBounty` to `msg.sender`. Through an account, those credits land in the
member's balance. A router would have collected them for nobody in particular.

## R4. Where a fee can be taken

HashPerp keeps nothing and has no hook. `msg.value` on a payable call is credited to the caller's
balance before anything else. So the only place a platform fee can be taken without touching
margin already at the market is the value in flight on the way in. Taking it on `requestOpen`
(notional known from `getIndex()` in the same block, same rounding as the market's own
`minNotional` check) is the one point where amount, consent and payment coincide.

## R5. Notional and the index

`notional = ceil(size × index / 1e18)`, sizes in 18 decimals, index in wei per unit per day. The
index is a windowed reading of block difficulty and reward; it changes when a reading is taken,
which any call can do. A quote is therefore good for the rate, not the amount (plan D5).

## R6. CREATE2 inputs, reproduced

Arachnid proxy `0x4e59b44847b379578588920cA78FbF26c0B4956C`; salt
`keccak256("chippr.hash-perp.v0.4.0")`; init code = creation bytecode ++ ABI-encoded parameters.
Compiling hash_perp at c69fa88 with native solc 0.8.28 (shanghai, runs 10000, `bytecodeHash:
none`) and running its own `create2-deploy.js` plan reproduced the live Mordor address
`0x78F8f9de398516f1381DDefBFC367297Cc6FC737` and init-code hash exactly, which shows the toolchain
here is byte-exact. The same run with the ETC parameter file gives
`0xebcDCca3B04e0F1c36639EE6878b2d9BDdDC2c68`. The constructor reads nothing from `msg.sender`, so
the address depends on parameters alone. The ETC set is a draft: a changed parameter is a changed
address.

## R7. Toolchain mismatch

This repo compiles 0.8.24 for `paris`; HashPerp needs 0.8.28 and `shanghai` (PUSH0). It is not
vendored into `contracts/`. Tests deploy the recorded `HashPerpHarness` artifact (settable
difficulty) on Hardhat's default hardfork, which executes shanghai bytecode. The interface file
`IHashPerp.sol` is the only Solidity this repo holds about the market, and the frontend ABI is
generated from the upstream artifact.

## R8. What ETC and Mordor already have

Mordor records a FeeRouter, a SanctionsGuard and the admin Safe. Ethereum Classic records none of
the three. Neither network has a bundler, so the passkey UserOp rail cannot submit there
(spec 105, write-rail rule).

## R9. The FeeRouter's shape

`feeBps(serviceId)` returns 0 for a service that is not registered and `treasury()` may be zero.
Both mean "no fee" in the account, so an unregistered service never blocks a member. `Wrapped`
charging is USDC-into-vault and does not fit native coin; `ConfigOnly` is the existing kind for a
rate another component charges (Polymarket, Hyperliquid builder).

## R10. Existing legal wording

`frontend/src/legal/terms.md` and `risk-disclosure.md` describe perps as third-party venues reached
by link. This feature is a contract FairWins deploys an account layer in front of. Not amended
here (the document hash is the version); required before any network whose coin has value.

## R11. The bytecode baseline: twelve additions, and a harness that moved and moved back

`specs/075-monorepo-workspaces/baseline-bytecode.json` was re-recorded. Twelve entries are new
(the two contracts, three interfaces, five mocks and helpers, the upgrade mock, the property
harness). **No existing entry differs from `staging`'s** in the tree as committed.

That was not true of an earlier state of this branch, and the difference is worth recording.
Before the `maxFee` parameter was added, the same re-record changed one existing entry,
`contracts/test/WagerPoolFuzzTest.sol`. Measured then, with the same native solc 0.8.24
(`e11b9ed9`) throughout:

- A clean checkout of `origin/staging` (`ff9189f9`) compiled byte-identical to its own baseline:
  177 contracts, 0 changed. So the baseline was not stale.
- The same checkout plus one trivial contract under `contracts/hashperp/` was still identical for
  all 177. So "any new file" was not the cause.
- That state's full file set moved `WagerPoolFuzzTest` and nothing else. No file in its import
  closure was touched (`WagerPool`, `WagerPoolFactory`, `MockERC20`, `ERC1967Proxy`, `FuzzActor`),
  and each of those kept its recorded digest.

After `maxFee` was added to the new contracts (no other file changed), the harness compiles to
its `staging` digest again. So a source that never changed produced two different bytecodes
depending only on what else was compiled with it. With `viaIR`, generated Yul names carry AST
ids and ids are assigned across the whole compilation unit; that is the likely mechanism, and it
is an inference from these measurements. The id dependence itself was not isolated here.

What it touched: a Medusa property harness, deployed nowhere. What it means for the gate: a
change that adds files can move the bytes of a contract it does not import, in either direction.
The byte gate reports that, and a report naming a DEPLOYED contract needs the same reading as any
other. Nothing here shows that it cannot happen to one.

## Not verified here

- The session cache of the log scan (`lib/chain/logScan.js`) does not rewind for a reorganisation.
  A request re-mined into a block already scanned would be missing from the account's log while
  the list reads as complete, until a reload. It is the repo's shared seam and is not changed
  here; lookup by number still reaches the position.
- `owner()` naming the member is not proof that an address is one of this factory's clones.
- No read against live Mordor: the RPC hosts are not reachable from the build environment. The
  Mordor address is taken from hash_perp's deployment record and reproduced by derivation, not
  probed.
- Who holds `DEFAULT_ADMIN_ROLE` and what `treasury()` returns on Mordor's FeeRouter. Read both
  before any non-zero rate.
