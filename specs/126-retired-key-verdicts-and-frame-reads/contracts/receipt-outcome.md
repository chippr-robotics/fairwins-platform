# Contract: receipt outcome

`readReceiptOutcome(receipt, transaction = null)` is pure. The caller fetches the transaction, and
only for a type-6 receipt whose status is 0.

| Receipt | `kind` |
| :-- | :-- |
| status is success, any type | `success` |
| status is failure, not type 6 | `reverted` |
| type 6, failure, a `DEFAULT` or `SENDER` frame has outcome `succeeded` | `partial` |
| type 6, failure, no such frame | `reverted` |
| type 6, failure, modes or outcomes missing, or the two lists differ in length | `unresolved` |
| status missing | `unresolved` |

- Accepts viem's (`'success'`, `'0x6'`) and ethers' (`1`, `6`) spellings.
- An unknown type other than 6 keeps today's status meaning.
- A missing `gas`, `to` or `value` stays missing. It is never turned into zero.

## What members are told

| `kind` | Text |
| :-- | :-- |
| `reverted` | as today |
| `partial` | "Part of this transaction went through. Step 3 of 4 succeeded; step 4 of 4 failed." |
| `unresolved` | "This transaction did not fully succeed. We could not tell which parts took effect. Check it in a block explorer before you try again." |

`waitForReceipt` throws for all three. `partial` and `unresolved` use the codes `PARTIAL_EXECUTION`
and `OUTCOME_UNRESOLVED`, never `CALL_EXCEPTION`, because existing code reads that one as "nothing
happened". No surface should offer a retry for either; the ones known to, and the ones
not yet judged, are listed at the end of this file.

## Corrections made while implementing (slice 3)

**Wording variants of `partial`.** Steps are numbered over all frames; only `DEFAULT` and `SENDER`
frames are named. Several successes read "Steps 1 and 3 of 4 succeeded". A rolled-back frame "was
undone" and a skipped one "was skipped".

**What the installed libraries return** (viem 2.56.5, ethers 6.17.0, read through a local JSON-RPC
server, `frontend/src/test/frames/clientReads.test.js`):

- viem keeps `payer` and `frameReceipts` on a receipt. Its **transaction** has no `type` at all,
  only `typeHex: '0x6'`; `gas`, `value` and `input` are absent.
- ethers drops `payer` and `frameReceipts` from a receipt, and **throws** on a type-6 transaction
  and on a block fetched with its transactions. So a status-0 receipt that came through ethers is
  read again through the viem client, and the operator scripts read raw RPC.

**fukuii does not implement the pinned revision's `outcome`.** At `hegota-devnet-1` `d3e71bf` its
frame receipts carry status and gas but no `outcome`, so every failed frame transaction from it
reads `unresolved`. That is the contract working as written, not a defect in the app; it becomes
`partial` or `reverted` when the client adds the field.

**Readers R7 missed.** The mini-app host's `wait` (ethers, never threw), so R7's "whose `wait` gives
the outcome first" was false until the host was changed; `keyRegistryService`, which waits through
an ethers `Contract`; and the catch blocks that turned any error into "nothing happened" or offered
a retry (`useHashPerpTrade`, the Earn sheets, the purchase progress view, creation progress, wager
rows, acceptance, resolution, vault creation, group pay, transfers, the legacy sweep).

**What "no retry" means on a form.** On the surfaces changed in this slice, one more tap does not
send again: the sending control is removed or disabled, or the amount is cleared. Where a form keeps
its values, `hooks/useIncompleteLock` holds the control until the member changes an input or closes
and reopens the form. A control that takes no input (reward claims, ready exits, poke) is released only
by reopening. Resetting a form to the same request does not release it. It does not stop a member from starting over once they have looked.

**Two extra reads have a deadline.** The receipt re-read and the transaction read each give up after
10 seconds, and the answer is then `unresolved`.

**Not closed: must be done before any network with type-6 transactions is offered (backlog B-059).**
These surfaces show the right sentence but keep a live button, so a second tap sends again:

- `VaultQueueView` / `useVaultProposals` (Protect queue actions)
- `usePools` (wager pools)
- `useFundingPools` (funding pools)
- `useVouchers` (membership vouchers)
- `useAdminTx` (admin console writes)
- `EarnRewardsView` / `useEarnRewards` (reward claims)

These callers also wait for a receipt and have **not been judged**. B-059 has to open each one:

- `CallsignPanel`, `ControllersPanel`, `SubmitAppPanel`
- `useEncryption`, `useDataBackup` / `backupRegistry`, `useNullifierContracts`
- `useCustodyVaults`, `submitAsActiveAccount`, `safeVault`
- `AdminSafeQueue`, `safeProposingSigner`
- the `clearpath` package's forms

The list comes from a search for `.wait(`, `sendCalls(` and `waitForReceipt(` in `frontend/src` and
`frontend/miniapps`. Repeat that search when B-059 starts, because new callers will have appeared.

**Two limits of the lock.** It also survives an account switch on a view that stays open (HashPerp,
Take a challenge) until the view is left. Any host message replaces the held notice, and while the
notice is up it silences toasts from every mini-app.

**The `token-mint` package.** It is frozen, and treats any `wait` rejection as success
(`useTokenFactory.runCreate`). The host shows the sentence as a held notice, which the package's own
toast cannot replace; it stays until the member dismisses it or a host screen says something else.
The package's **own panel still reads "Token created and confirmed on-chain."** beside that notice.
The host cannot change that without never settling `wait()`, which this slice does not do. The
package needs the fix at its next release, also before B-059 closes. `useTransfer` has no ledger
status for an incomplete outcome, so the record stays "in process" with the sentence and hash on it.
