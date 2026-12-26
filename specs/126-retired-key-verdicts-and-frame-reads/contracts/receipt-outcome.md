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
happened". No surface offers a retry for either.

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

**What "no retry" means on a form.** The button that sent it is removed or disabled, or the amount
is cleared so one tap cannot send it again. It does not stop a member from starting over once they
have looked.

**Left as it is.** The frozen `token-mint` package treats any `wait` error as success
(`useTokenFactory.runCreate`); the host shows its own notice with the sentence, and the package
needs the fix at its next release. `useTransfer` has no ledger status for an incomplete outcome, so
the record stays "in process" with the sentence and hash on it.
