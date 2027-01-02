# Legacy account recovery (spec 062)

The **Recovery** section (formerly "Backup & Security") lets a member bring an older account into
FairWins from a raw **EOA private key** or a **BIP-39 word list**, store it encrypted on-device, and
optionally move its funds to a smart account. It is a **frontend-only** feature — no contracts, no
gateway — that composes existing subsystems.

## Where it lives

| Concern | Module |
|---|---|
| Classify / encrypt / decrypt / vault / sweep | `frontend/src/lib/recovery/legacyKeys.js` |
| Transfers signed and not yet seen to end | `frontend/src/lib/recovery/unconfirmedTransfers.js` |
| One sweep at a time across tabs | `frontend/src/lib/recovery/sweepLock.js` |
| Backup-synced encrypted store (ciphertext only) | `frontend/src/lib/recovery/legacyRecoveredKeysStore.js` |
| BIP-39 word suggestions (typo help) | `frontend/src/lib/recovery/bip39Suggest.js` |
| Audit ledger record (no secrets) | `frontend/src/data/ledger/sources/legacyRecoverySource.js` |
| UI (guided bottom sheets) | `frontend/src/components/account/LegacyKeyRecoveryPanel.jsx` |
| Backup domain registration | `frontend/src/lib/backup/syncedObjects.js` (`legacyRecoveredKeys`) |

## Rules to keep

- **Secrets are encrypted at rest, never in the clear, never transmitted, never logged.** The raw
  private key / mnemonic is wrapped with AES-GCM under a PBKDF2-SHA256 (650k) key stretched from a
  member-chosen passphrase. A wrong passphrase fails the GCM tag — never fall through to substitute
  material. Only the **ciphertext blob** (`{ v, kind, address, salt, iv, ct, iterations, importedAt }`)
  is persisted or backed up.
- **The vault is per-account.** `legacyKeyVault(account)` is a CRUD facade over
  `legacyRecoveredKeysStore` (userStorage key `legacy_recovered_keys`). The store owns the key + shape;
  do not read/write that key from anywhere else.
- **Moving funds is OPTIONAL.** Storing the encrypted secret completes recovery (the SAVED screen).
  The sweep (`sweepAllAssets`) moves **all supported fungible assets** — native + every supported
  ERC-20 from `getPortfolioRegistry(chainId)` — ERC-20s first, native last (leaving a gas reserve).
  It returns a **per-asset outcome** array; one asset failing never aborts the rest, and nothing is
  silently dropped. NFTs/collectibles are out of scope and disclosed as such.
- **What the member was shown bounds what is signed.** `quoteAllAssets` returns a fee and a
  `feeLimit` (1.5 times the fee: three full blocks of base-fee rise) for every asset, the panel shows
  the total and the limit, and `sweepAllAssets` takes that quote back as `quoted`. A leg is signed
  with a stated nonce, gas limit and fee, and is refused when its gas limit times price is above the
  limit shown for it, or when the node's gas estimate is above the ceiling for that kind of transfer.
  A refused price is not carried to the next leg. The quote stands for one account, one destination
  and one network; changing any of them withdraws it. Not covered: a node that overstates the fee
  when the quote is read (the member sees the figure and can decline).
- **An unread balance is not a zero.** An asset whose balance could not be read is listed in the
  quote's `unread`, named in the panel, and not sent. `hasNative` is `null` when the coin is one of
  them, so the panel does not say the account has none. The sweep reads balances again: an asset that
  cannot be read then is a `failed` outcome, and the other assets still move. So "Funds moved" never
  appears over an asset nobody could read.
- **"Funds moved" means everything that had a balance moved.** Every asset that was not sent carries a
  code from `NOT_SENT` (`reason` on a `skipped` or `failed` outcome), and `components/account/sweepCopy.js`
  turns the outcomes into the closing sentence: success, a partial result that names what stayed and
  why, or "Nothing was moved". Do not read the `error` sentence to decide anything. An asset the
  quote showed and that is empty when the sweep starts is `gone`: it is named, and the result is
  partial. The quote is withdrawn once anything was sent, because its balances are no longer true.
- **A transaction the node may have is never "failed".** After it is handed over there are three
  answers. `sent`: its own receipt says success. `failed`: its own receipt says it reverted, or it was
  refused. `uncertain`: everything else, such as a wait that timed out, a lost connection, "already
  known", or another transaction mined at that nonce. The outcome carries `txHash` and `nonce`, and the
  panel links to the transaction.
- **A refusal takes two facts.** Every endpoint that was asked named a reason to refuse this
  transaction, AND the node says it does not know the hash of what was signed (viem's
  `TransactionNotFoundError`; any other answer to the lookup is not enough). `lib/chains/broadcastOutcome.js`
  lists the codes that are a reason by themselves. `-32000` is not one of them: nodes also use it for
  "request timed out", so it counts only with words that name a reason. An HTTP failure is never a
  refusal, whatever its body says. When an endpoint answers a send with an HTTP error and a JSON-RPC body,
  the member is told the status and the node's words, after the sentence that says it is not confirmed.
  `lib/chains/publicClient.js#nodeFetch` writes that sentence once, for every send through
  `getPublicClient` (B-119). It removes the URL path and every request header value from the node's words.
  A send that shared its HTTP body with reads keeps the status too, and each read gets its own entry of the
  failed body where it has one (B-122).
- **The same words reach every signer that broadcasts bytes of ours** (B-122): a recovered key, a hardware
  wallet, an ethers signer on our provider. `broadcastOutcome.js#sendFailure` passes a refusal on as it is.
  For anything else it says the transaction may have gone out and which one to look for, and carries
  `OUTCOME_UNRESOLVED`, so a screen that asks `isIncompleteOutcome` does not call it failed or send it
  again. An injected wallet broadcasts for itself, so its errors are its own. A wait for a receipt that
  times out is not covered either: outside this sweep a screen still shows that as a plain error.
- **An uncertain transfer ends the sweep**, unless it is known to be mined (a partly executed type 6
  transaction). The rest are `not-tried` and nothing is signed for them: a transfer at the next nonce
  could wait behind a gap and go through much later.
- **Trying again after that** starts with "Check balances", which also asks about the unconfirmed
  transfer (`checkUnconfirmed`). While the network still has it, or will not say, nothing can be sent,
  and `sweepAllAssets` checks again itself before it signs. When the network has no record of it and
  the `latest` count is exactly its nonce (and `pending` is not past it), the next sweep STARTS at that
  nonce, the lowest if there are several, never at the `pending` count. So at most one of the two can be
  mined. Not found with the `pending` count past its nonce is `waiting`: something holds that nonce in a
  mempool the lookup does not see, and it may be this transfer.
- **A `latest` count below the earlier transfer's nonce is `behind`, and nothing is signed** (B-118). Either
  this node has not caught up, or a transaction before the earlier one was dropped. A transfer signed at
  that nonce would wait behind the gap and could go through much later. The member is told to check again
  shortly and, if that does not help, to try another endpoint.
- **Only an unbroken run is sent again** (B-121). A transfer further on than the count becomes `missing` when
  every nonce from there up to it belongs to one that is. With 7 and 8 open and a count of 7, the sweep
  starts at 7 and reaches 8. With 7 and 10 open, 10 stays `behind` and holds up the sweep.
- **The way out of `behind`** (B-121). If a transaction before it really was dropped, `behind` never clears by
  itself. The panel then offers "Stop waiting for this transfer", behind a confirmation. It never happens by
  itself, and the record is not forgotten: it is marked `setAside`, is checked at every balance check, and
  goes when its ending has been shown. While it is `behind` it holds nothing up, and the sweep starts at the
  network's own `pending` count. Should it turn up (`waiting`), or the network not answer, it holds up the
  next sweep again. What can still happen after that:
  - The new sweep moves the whole balance. If it fills the gap, the earlier transfer becomes valid and finds
    nothing to move. A token transfer then reverts, which can cost the account a fee. A coin transfer is
    invalid for lack of funds.
  - Both CAN move value when more of the same asset arrives in the account after the new transfer and covers
    the earlier amount. The earlier one then sends that to its own destination. Nothing can rule this out
    once the earlier transaction is signed, so the confirmation and the panel say not to send more there.
  - The earlier transfer can take the nonce of a later leg of the new sweep. That leg then does not go
    through and its asset stays.
  - If the new sweep does not send that asset (its fee rose above the limit), the earlier one may still do
    so, to its own destination.
- **A retry refused as a replacement** means the earlier transfer is still held somewhere. That asset is
  `uncertain` with the EARLIER hash, not `failed`, and nothing after it is signed.
- **An earlier transfer keeps its own destination.** The panel names it when the one entered now differs.
  It says once how a settled transfer ended (went through, failed, or not readable), then forgets it. The
  ending does not depend on the destination, so it stays on screen when that changes.
- **A transfer is written down before it is sent** (B-118). `sweepAllAssets` calls `onSigned` with the hash
  and nonce before any node sees the transaction, and the panel stores them (`unconfirmedTransfers.js`).
  So a reload during the wait, or leaving the page, does not lose it. The record leaves the store when its
  ending has been on screen, and not before: not when the balances could not be read, and not when the
  sheet was closed during the check. The key is `legacy_sweep_unconfirmed_v1`, per signed-in wallet, on this
  device. It holds public facts only: account, chain, hash, nonce, asset, destination, time, and whether the
  member stopped waiting for it. It is not in `lib/backup/syncedObjects.js`, and a test asserts that. There
  is no limit on how many are kept (B-121): a limit would forget one. The browser's own storage limit is
  the bound, and a record it refuses is the `unsaved` case below.
- **Two tabs cannot both sign** (B-121). The panel runs the look at the store and the whole sweep under a
  Web Lock named for the recovered account and chain. It does not wait for the lock: when another tab has
  it, nothing is signed and the panel says so. Without `navigator.locks` the look at the store alone stands
  between two tabs, and two that look at the same moment can both send. The lock covers this sweep only, not
  a send made while operating as the recovered account.
- **What is left to chance:** a transfer that this node dropped and another node still holds reads as
  `missing`. It can still be mined, in place of the new one, to its own destination. And only this browser,
  signed in with the same wallet, knows of an open transfer. Another device, another signed-in wallet, or
  this browser after its data was cleared signs at the `pending` count, and both transfers can go through.
  The panel says so while one is open. When the browser refuses to store the record, it is kept until a
  reload. The panel then says, at the uncertain result itself and at every later check while the transfer
  is open, not to reload or close the page.
- **"Transfer all" is offered when at least one asset can go.** Each quoted holding has `blocked`:
  `no-fee`, `below-fee` (the coin left after the fees of the assets before it does not cover that asset's
  fee), or `null`. Those fees are estimates and usually come out lower, so the sweep still tries, and
  the panel says "may" while anything can go. When the coin was not read, tokens are not blocked on it.
- **The gas for sending coin is known or it is not sent.** An address with no code takes 21,000. A
  contract (a deployed passkey account is one) needs the network's estimate. If the estimate or the
  code read fails, the coin has no fee and stays. Arbitrum always needs the estimate, because its gas
  includes the cost of posting to Ethereum. The limit that is signed is 20% above either figure.
- **Optimism and Base charge a second fee**, for posting the transaction to Ethereum. It is taken
  from the account's coin on top of gas times price, and no field of the transaction limits it. Each
  asset's `fee` and `feeLimit` include it, and the coin transfer leaves it behind. It is read with
  viem's `estimateL1Fee`, which asks the chain's `GasPriceOracle` contract, and half as much again is
  set aside, which covers three Ethereum blocks of base-fee rise. It is read again before each
  transfer and held to the limit that was shown. The limit bounds what is signed, not what is charged:
  this fee is set when the transaction is included, so the final fee can be higher. The quote's
  `hasL1DataFee` is true on these chains, and the panel then says so under the limit. If it cannot be read, that asset has no fee and is
  not sent. The chains are named in `OP_STACK_CHAINS` in `legacyKeys.js`, because `NETWORKS` has no
  field for this; a new chain of this kind has to be added there. **This has been tested only against
  a fake node, never a live Optimism or Base node.** The separate operator fee those chains can also
  switch on is not read; if one is charged, the network can refuse the coin transfer, or the
  transfer can wait without confirming.
- **Recovered accounts are first-class.** Saving to the address book uses `useAddressBook()`
  (`findByAddress` → `addContact`/`updateContact`) so the account is usable on every picker. The
  encrypted records ride the spec-032 backup via the `legacyRecoveredKeys` synced object (not
  network-scoped — a legacy EOA address is the same across EVM chains).
- **Audit without leakage.** `captureLegacyRecovery(account, chainId, { recoveredAddress, source })`
  appends one client-ledger record (`kind: 'legacy_account_recovered'`, `refs` = address + type only)
  with a **stable entryId**, so it is idempotent and never carries key material.

## End-to-end coverage

Two specs cover this feature, split by the tiering rule that a flow validatable without a chain
must not sit in the full tier ([the tiering policy](./e2e-testing-policy.md)):

- `frontend/cypress/e2e/fast/28-legacy-recovery.cy.js` — the import, asserted against the STORAGE
  rather than the screen, plus spec 063's cross-chain scan.
- `frontend/cypress/e2e/full/28-legacy-recovery-sweep.cy.js` — the sweep, judged by chain state.

Status and depth per flow live in the [coverage matrix](./e2e-coverage-matrix.md); it is generated,
so record changes in `frontend/cypress/coverage/matrix.json` and run `npm run e2e:matrix`.

Notes for anyone extending these:

- The sweep is the reason `cy.mockWeb3Provider` grew `realBalances`. The default mock answers a
  fixed 100 ETH for **every** address, which is harmless while a spec only reads the connected
  account and a fabrication the moment it reads one it does not control — such as a recovered
  legacy key.
- Fixtures come from the `legacyFixture` Cypress task (`frontend/cypress.config.js`), which mints a
  **fresh** EOA per test. A fixed key accumulates balances across runs, and "what moved" stops
  being a property of the code.
- The per-asset failure has to be forced at the moment of TRANSFER. `sweepAllAssets` re-reads
  balances itself, so draining a token before "Transfer all" just drops it from the run and proves
  nothing. `makeTokenRefuse` swaps in `ReentrantToken`'s code (contracts/mocks) over the token the
  app scans and arms it to refuse one transfer — a token that holds the balance and declines to
  move it, which is what a blocklisting stablecoin does. Balances are untouched by the swap, and
  the per-spec chain checkpoint restores the original code.
- Writing these tests found two real defects in `sweepAllAssets`, both fixed and both invisible to
  the unit suite because a stubbed provider's nonce and balance never move: the coin leg reused a
  token leg's nonce, and its value was sized from a balance taken before the token transfers had
  paid their gas. With any ERC-20 to move first, the member's coin never left.
- Moving funds is optional, so both tiers assert that too: storing the key completes recovery, and
  on chain nothing moves until the member asks.

## Testing note

Under vitest+jsdom, Node's `Buffer` leaks in and ethers' default sha256 returns a `Buffer` its own
`hexlify` rejects, breaking BIP-39 parsing. Any suite that exercises mnemonics calls
`registerEthersCrypto()` (`frontend/src/test/recovery/registerEthersCrypto.js`) to register
`@noble/hashes`. Real browsers have no `Buffer` and use the pure-JS path — production is unaffected.

See `specs/062-legacy-account-recovery/` for the spec, plan, and task breakdown.
