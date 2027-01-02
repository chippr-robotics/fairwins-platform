# Contract: `lib/recovery/legacyKeys.js` (extended)

This feature **adds** the multi-asset sweep functions below. The native-only pair they replaced,
`quoteNativeSweep` and `sweepNativeToSmartAccount`, was deleted with backlog B-111: nothing called it,
it showed no fee, and it sent 21,000 gas to a contract.

## Existing

- `classifySecret(input) → { kind: 'privateKey'|'mnemonic', address, secret, wordCount } | { kind: 'empty'|'invalid' }`
- `addressFromSecret({ kind, secret }) → string`
- `signerForSecret({ kind, secret }, { chainId?, client? }) → Signer | null`
- `encryptLegacySecret({ secret, kind, address, passphrase, deps? }) → Promise<VaultEntry>`
- `decryptLegacySecret({ entry, passphrase, deps? }) → Promise<string>`  *(wrong pass ⇒ throws)*
- `legacyKeyVault(storage?) → { list, get, has, set, delete }`

### Amendment (spec 110, T028) — the chain is an argument, not a provider

`walletFromSecret({ kind, secret }, provider?)` is **replaced** by the two functions above, and
every network-touching function takes `chainId` (with `client` as the injection point) in place of
a `provider`. The split is deliberate and the rename is the point: a caller that wanted only an
address (`crossChainDerive`) was building a whole signer to read `.address` off it, and a stale
caller passing a provider positionally into the new shape would have silently got an
address-only object instead of a signer. A rename makes that a build error.

`Signer` is an ethers-SHAPED duck type (`lib/chains/localKeySigner.js`) over a viem local
account — `sendTransaction`/`getAddress`/`signMessage`/`signTypedData` plus `provider`, with
`tx.wait()` rejecting on a reverted receipt exactly as ethers' did. It is `null` when the chain
has no configured route; `unlockLegacyAccount` raises rather than returning one, because a caller
handed `null` there would report "unlocked" and fail at the first send.

Two library differences are handled at the seams rather than here: the fee policy
(`lib/chains/feeData.js` — viem's own estimate is 1.2× base where ethers' was 2×, and it throws
outright on a legacy-priced chain such as ETC 61 / Mordor 63) and the nonce floor at zero
(`lib/chains/localKeySigner.js` — viem's stale-read guard is written `previousNonce > 0`, so a
never-used recovered account gets its first two transactions at the same nonce).

## New: `quoteAllAssets`

```
quoteAllAssets({ kind, secret, chainId, to, client?, registry? }) → Promise<{
  from: string, to: string | null, chainId: number,
  holdings: Array<{ asset, balance: bigint, fee: bigint | null, feeLimit: bigint | null,
                   blocked: 'no-fee' | 'below-fee' | null }>,   // why it cannot be sent now (B-115)
                                                 // balance read and not zero; ERC-20s then native
  unread: asset[],                               // balance could not be read (B-110)
  networkFee: bigint, networkFeeLimit: bigint,   // totals of the fees that are known
  nativeGasReserve: bigint | null,               // the coin's own fee
  nativeGasLimit: bigint | null,
  gasPrice: bigint, maxPriorityFeePerGas: bigint | null,
  hasNative: boolean | null,                     // null: the coin balance could not be read
  hasL1DataFee: boolean,                         // Optimism, Base: the final fee can be above the limit
}>
```

- `registry` defaults to `getPortfolioRegistry(chainId).filter(a => a.kind === 'native' || a.kind === 'erc20')`.
- Reads native via `getBalance(from)` and each ERC-20 via `balanceOf(from)` on the chain's client, **concurrently**.
- Leaves out only a balance that was read as zero. A failed read goes to `unread`.
- `fee` is gas times price, plus on Optimism and Base the Ethereum data fee with half as much again
  set aside. `null` means the network gave no usable answer for any part of it, or no `to` was given;
  that asset is not sent. `feeLimit` is 1.5 times `fee`.
- Gas for the coin: 21,000 when `to` has no code, otherwise the network's estimate (always the
  estimate on Arbitrum), plus 20%. A failed estimate or code read means no fee, never 21,000.
- `blocked` is cumulative, in the order the sweep sends. It is `below-fee` for a token when the coin left
  after the fees of the assets before it does not cover its fee, and for the coin when what is left is
  not above its own fee. Fees are counted without the margin on the data fee, except the coin's own. A
  coin that was not read blocks nothing.
- Read-only; no signing.

## New: `sweepAllAssets`

```
sweepAllAssets({ kind, secret, to, chainId, quoted, unconfirmed?, client?, onSigned?, onProgress? }) → Promise<Array<{
  asset, status: 'sent'|'skipped'|'failed'|'uncertain', reason?: string, txHash?: string, error?: string,
}>>
```

- Validates `to` (`lib/evm/address#isAddress`) and `to !== from`; throws on invalid destination.
- Transfers **ERC-20s first** (an `encodeFunctionData` `transfer(to, value)` call sent through the signer → `.wait()`),
  then **native last** (send the balance less its own fee if positive, else native `skipped`).
- A single asset failure is caught and recorded as `status:'failed'` with `error`; the sweep **continues**.
- **`quoted` is required** (amended with backlog B-108): it is the `quoteAllAssets` answer the surface
  displayed. Every leg is signed with a stated nonce, gas limit and fee, and a leg whose network
  fee is above the `feeLimit` shown for that asset (1.5 times the estimate) is `failed` with
  a sentence naming both amounts. An asset the quote showed no fee for is not sent. A gas estimate
  above the ceiling for a token transfer or a coin transfer is `failed`, never signed.
- Balances, the coin's gas and the data fee are read again (amended with B-110 and B-111). Any of them
  that cannot be read now makes that asset `failed` with a sentence, and the sweep continues. The data
  fee counts towards the `feeLimit` check.
- `reason` (amended with B-115) is on every `skipped` and `failed` outcome, and is a `NOT_SENT` code:
  `empty`, `gone`, `not-tried` or `below-fee` when `skipped`; `below-fee`, `unread`, `no-fee`,
  `fee-above-limit`, `gas-too-high` or `failed` when `failed`. `empty` is the coin that the other
  transfers' fees used up. `gone` is an asset the quote showed a balance for and that is zero when the
  sweep starts. Every quoted asset ends with an outcome.
- Once a transaction is handed to the node: `sent` needs its own successful receipt; `failed` needs its
  own reverted receipt, or BOTH a refusal from every endpoint asked and an answer that the signed hash
  is not known; anything else is `uncertain`, with `txHash` and `nonce`. An `uncertain` transfer that is not known to be mined ends the sweep, and the remaining
  assets are `not-tried`.
- `unconfirmed` is the earlier `uncertain` transfers from this account (`asset`, `txHash`, `nonce`,
  `setAside?`).
  Throws before signing anything while `checkUnconfirmed({ from, chainId, client?, transfers })` answers
  `waiting`, `unread` or `behind` for one. `waiting` includes "not found, but the `pending` count is past its
  nonce". `behind` (amended with B-118) is "not found, and the `latest` count is below its nonce": a transfer
  signed there would sit behind a gap. `missing` (not found, and the `latest` count is its nonce) does not
  stop the sweep, which then starts at the lowest such nonce and not at the `pending` count. One at a later
  nonce is `missing` too only when every nonce between belongs to one that is (amended with B-121). The
  settled states are `sent`, `reverted`, `mined` (receipt not readable) and `closed` (not found, nonce used).
- One that is `behind` and `setAside` does not hold up the sweep (B-121). The member chose that, after
  reading what can still happen. With none `missing`, the sweep starts at the `pending` count. In any other
  state the mark changes nothing.
- In such a retry, a leg the node refuses as a replacement ends the sweep. It is `uncertain`, with the
  earlier `txHash`, when an earlier transfer at that nonce or later is of the same asset.
- `onSigned({ asset, txHash, nonce })` (optional, B-118) is called when a transfer is signed and before any
  node is asked to send it. That asset's `onProgress` is the next one. The caller stores the record then.
- An `uncertain` outcome whose endpoint answered with an HTTP error and a JSON-RPC body says so in `error`,
  with the status and the node's words (B-119).
- `onProgress(outcome)` (optional) is called after each asset for live UI.
- **Never** logs the secret; the signer is built once via `signerForSecret`, and ONE client serves the reads, the nonce, the fee schedule and every send.

## New: the store of unfinished transfers (`lib/recovery/unconfirmedTransfers.js`, B-118)

- `rememberTransfer(owner, { account, chainId, asset, to, txHash, nonce })` adds one. A known hash is left as it is.
- `listUnconfirmed(owner, { account, chainId })` reads the device each time. A malformed record is dropped, a
  malformed store is empty, and no number of records drops one (B-121). Every address, hash and symbol must
  be a string. `unsaved: true` marks one the browser would not store, `setAside: true` one the member stopped
  waiting for.
- `setTransferAside(owner, txHash)` adds that mark. It forgets nothing.
- `forgetTransfers(owner, txHashes)` is called only once the ending has been on screen.
- Never throws. See `data-model.md` for the shape.

## New: one sweep at a time (`lib/recovery/sweepLock.js`, B-121)

- `withSweepLock({ account, chainId, locks? }, work)` runs `work` under the Web Lock
  `fairwins:legacy-sweep:<account>:<chainId>`, asked for with `ifAvailable`. `work` reads the store and sweeps.
- Throws `SweepBusy`, without running `work`, when another tab has the lock. Any other failure to get it also
  runs nothing.
- Runs `work` with no lock where the browser has no Web Locks or keeps them from the page (`SecurityError`).

## Errors

- Invalid/empty destination → `throw new Error('Enter a valid destination address.')`
- Destination equals the legacy address → `throw new Error('Choose a destination other than the legacy account.')`
- No route for the chain → `throw new Error('No network connection to read balances.')`
- `quoted` is for another account, destination or network → `throw new Error('The account, destination or network changed since you checked. Nothing has been sent. Check balances again.')`
- Per-asset failures never throw out of `sweepAllAssets`; they surface as `failed` outcomes.
