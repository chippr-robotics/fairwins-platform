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
