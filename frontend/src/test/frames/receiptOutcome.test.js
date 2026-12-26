import { describe, it, expect, vi } from 'vitest'
import {
  readReceiptOutcome,
  describeReceiptOutcome,
  assertCompleteOutcome,
  incompleteOutcomeError,
  incompleteOutcomeMessage,
  isIncompleteOutcome,
  isFrameType,
  UNRESOLVED_MESSAGE,
} from '../../lib/chains/receiptOutcome'
import { waitForReceipt, toEthersReceipt } from '../../lib/chains/ethersCompat'
import {
  PARTIAL,
  FULLY_FAILED,
  PROOF_AND_VERIFY_ONLY,
  ROLLED_BACK,
  SPONSORED,
  SPONSOR,
  MISSING_FRAME_DATA,
  FUKUII_NO_OUTCOME,
  frameCase,
} from '../fixtures/frameTransactions'

const PARTIAL_TEXT = 'Part of this transaction went through. Step 3 of 4 succeeded; step 4 of 4 failed.'

/** viem's receipt spelling of a raw fixture. */
const viemReceipt = (c) => ({ ...c.receipt, status: c.receipt.status === '0x1' ? 'success' : 'reverted' })
const client = (c) => ({
  waitForTransactionReceipt: vi.fn(async () => viemReceipt(c)),
  getTransactionReceipt: vi.fn(async () => viemReceipt(c)),
  getTransaction: vi.fn(async () => c.transaction),
})

describe('readReceiptOutcome', () => {
  it.each([
    ['partial', PARTIAL, 'partial'],
    ['only validation succeeded', FULLY_FAILED, 'reverted'],
    ['only PROOF and VERIFY succeeded', PROOF_AND_VERIFY_ONLY, 'reverted'],
    ['a rolled-back batch', ROLLED_BACK, 'reverted'],
    ['sponsored success', SPONSORED, 'success'],
    ['no frame receipts', MISSING_FRAME_DATA, 'unresolved'],
    ['frame receipts without outcome (fukuii d3e71bf)', FUKUII_NO_OUTCOME, 'unresolved'],
  ])('%s', (_name, c, kind) => {
    expect(readReceiptOutcome(viemReceipt(c), c.transaction).kind).toBe(kind)
    expect(readReceiptOutcome(c.receipt, c.transaction).kind).toBe(kind)
  })

  it('counts a DEFAULT frame as an effect', () => {
    const c = frameCase(9, [['verify', 'succeeded'], ['default', 'succeeded'], ['sender', 'failed']])
    expect(readReceiptOutcome(c.receipt, c.transaction).kind).toBe('partial')
  })

  it('is unresolved when the transaction is missing, short, or names an unknown mode', () => {
    expect(readReceiptOutcome(PARTIAL.receipt).kind).toBe('unresolved')
    expect(
      readReceiptOutcome(PARTIAL.receipt, { frames: PARTIAL.transaction.frames.slice(1) }).kind,
    ).toBe('unresolved')
    const longer = { frames: [...PARTIAL.transaction.frames, PARTIAL.transaction.frames[0]] }
    expect(readReceiptOutcome(PARTIAL.receipt, longer).kind).toBe('unresolved')
    const odd = { frames: PARTIAL.transaction.frames.map((f, i) => (i === 3 ? { ...f, mode: '0x9' } : f)) }
    expect(readReceiptOutcome(PARTIAL.receipt, odd).kind).toBe('unresolved')
  })

  it('is unresolved without a status, and keeps the status meaning for every other type', () => {
    expect(readReceiptOutcome({ type: 'eip1559' }).kind).toBe('unresolved')
    for (const type of ['legacy', 'eip1559', '0x7f', 2, 127]) {
      expect(readReceiptOutcome({ type, status: 0 }).kind).toBe('reverted')
      expect(readReceiptOutcome({ type, status: 1 }).kind).toBe('success')
    }
  })

  it('carries the payer for a frame transaction only', () => {
    expect(readReceiptOutcome(SPONSORED.receipt).payer).toBe(SPONSOR)
    expect(readReceiptOutcome({ type: 'eip1559', status: 1, payer: SPONSOR }).payer).toBeNull()
  })

  it('recognises every spelling of type 6', () => {
    for (const v of [{ type: '0x6' }, { type: 6 }, { typeHex: '0x6' }]) expect(isFrameType(v)).toBe(true)
    for (const v of [{ type: 'eip7702' }, { type: '0x60' }, { type: 0 }, {}, null]) expect(isFrameType(v)).toBe(false)
  })
})

describe('what the member is told', () => {
  it('names the steps', () => {
    expect(describeReceiptOutcome(readReceiptOutcome(PARTIAL.receipt, PARTIAL.transaction))).toBe(PARTIAL_TEXT)
  })

  it('says undone and skipped rather than failed', () => {
    const c = frameCase(10, [
      ['sender', 'succeeded'],
      ['sender', 'succeeded'],
      ['sender', 'rolledBack'],
      ['sender', 'failed'],
      ['sender', 'skipped'],
    ])
    expect(describeReceiptOutcome(readReceiptOutcome(c.receipt, c.transaction))).toBe(
      'Part of this transaction went through. Steps 1 and 2 of 5 succeeded; step 4 of 5 failed; step 3 of 5 was undone; step 5 of 5 was skipped.',
    )
  })

  it('says it could not tell', () => {
    expect(describeReceiptOutcome({ kind: 'unresolved' })).toBe(UNRESOLVED_MESSAGE)
    expect(describeReceiptOutcome({ kind: 'reverted' })).toBeNull()
  })

  it('is found through a cause chain, and in no other error', () => {
    const inner = incompleteOutcomeError({ kind: 'unresolved' }, null)
    const wrapped = new Error('Purchase failed', { cause: inner })
    expect(isIncompleteOutcome(wrapped)).toBe(true)
    expect(incompleteOutcomeMessage(wrapped)).toBe(UNRESOLVED_MESSAGE)
    const plain = Object.assign(new Error('x'), { code: 'CALL_EXCEPTION' })
    expect(isIncompleteOutcome(plain)).toBe(false)
    expect(incompleteOutcomeMessage(plain)).toBeNull()
  })
})

describe('waitForReceipt', () => {
  it('throws PARTIAL_EXECUTION, never CALL_EXCEPTION', async () => {
    const error = await waitForReceipt(client(PARTIAL), PARTIAL.hash).catch((e) => e)
    expect(error.code).toBe('PARTIAL_EXECUTION')
    expect(error.message).toBe(PARTIAL_TEXT)
    expect(error.shortMessage).toBe(PARTIAL_TEXT)
    expect(error.receipt.hash).toBe(PARTIAL.hash)
  })

  it('throws OUTCOME_UNRESOLVED when frame data is missing or the transaction cannot be read', async () => {
    const a = await waitForReceipt(client(MISSING_FRAME_DATA), MISSING_FRAME_DATA.hash).catch((e) => e)
    expect(a.code).toBe('OUTCOME_UNRESOLVED')
    const broken = client(PARTIAL)
    broken.getTransaction = vi.fn(async () => {
      throw new Error('timeout')
    })
    const b = await waitForReceipt(broken, PARTIAL.hash).catch((e) => e)
    expect(b.code).toBe('OUTCOME_UNRESOLVED')
  })

  it('keeps CALL_EXCEPTION for a frame transaction in which nothing took effect', async () => {
    const error = await waitForReceipt(client(PROOF_AND_VERIFY_ONLY), 'h').catch((e) => e)
    expect(error.code).toBe('CALL_EXCEPTION')
    expect(error.message).toBe('transaction execution reverted')
  })

  it('leaves a plain revert exactly as it was, with no extra read', async () => {
    const raw = { type: 'eip1559', status: 'reverted', transactionHash: '0xab', blockNumber: 5n }
    const c = { waitForTransactionReceipt: async () => raw, getTransaction: vi.fn(), getTransactionReceipt: vi.fn() }
    const error = await waitForReceipt(c, '0xab').catch((e) => e)
    expect({ ...error }).toEqual({
      code: 'CALL_EXCEPTION',
      shortMessage: 'transaction execution reverted',
      reason: null,
      receipt: toEthersReceipt(raw),
    })
    expect(error.message).toBe('transaction execution reverted')
    expect(c.getTransaction).not.toHaveBeenCalled()
    expect(c.getTransactionReceipt).not.toHaveBeenCalled()
  })

  it('fetches nothing for a successful frame transaction', async () => {
    const c = client(SPONSORED)
    await expect(waitForReceipt(c, SPONSORED.hash)).resolves.toMatchObject({ status: 1, payer: SPONSOR })
    expect(c.getTransaction).not.toHaveBeenCalled()
  })
})

describe('assertCompleteOutcome', () => {
  it('re-reads a receipt an ethers formatter stripped', async () => {
    const stripped = { type: 6, status: 0, hash: PARTIAL.hash }
    const c = client(PARTIAL)
    await expect(assertCompleteOutcome(stripped, c)).rejects.toMatchObject({ code: 'PARTIAL_EXECUTION' })
    expect(c.getTransactionReceipt).toHaveBeenCalledWith({ hash: PARTIAL.hash })
  })

  it('is unresolved when nothing can be read', async () => {
    const stripped = { type: 6, status: 0, hash: PARTIAL.hash }
    await expect(assertCompleteOutcome(stripped, null)).rejects.toMatchObject({ code: 'OUTCOME_UNRESOLVED' })
  })
})
