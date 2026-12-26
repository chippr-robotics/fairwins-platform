/**
 * Recorded-shape EIP-8141 (type 6) JSON-RPC responses (spec 126 T018).
 *
 * Built from execution-apis PR #907 at the pinned revision
 * a268a20568296b21319f2564f46b34de003cc487 (`src/schemas/receipt.yaml`, `transaction.yaml`),
 * and checked against those schemas when written. These are the RAW wire objects — hex quantities,
 * no client library's formatting — so a test feeds them to viem, ethers or a script through a
 * JSON-RPC endpoint and sees what that reader really returns.
 *
 * They are built here, not captured from a node: the revision is a draft, and fukuii's
 * hegota-devnet-1 build (d3e71bf) implements an earlier one that has no `outcome` field on a
 * frame receipt. `FUKUII_NO_OUTCOME` is that shape.
 *
 * Plain Node-resolvable module (no imports) so capture scripts can use it too.
 */

export const SENDER = '0x1111111111111111111111111111111111111111'
export const SPONSOR = '0x2222222222222222222222222222222222222222'
export const TARGET = '0x3333333333333333333333333333333333333333'
export const BLOCK_HASH = `0x${'b1'.repeat(32)}`
export const BLOCK_NUMBER = '0x10'
export const BLOCK_TIMESTAMP = '0x6955b900'
const ZERO_BLOOM = `0x${'00'.repeat(256)}`

const MODE = { default: '0x0', verify: '0x1', sender: '0x2', proof: '0x3' }
const STATUS_OF = { succeeded: '0x1', rolledBack: '0x1', failed: '0x0', skipped: '0x2' }

export const hashFor = (n) => `0x${n.toString(16).padStart(2, '0').repeat(32)}`

/** A log as it survives in a frame receipt and in the receipt's `logs`. */
export function frameLog({ address = TARGET, topics = [`0x${'aa'.repeat(32)}`], data = '0x', hash, index = 0 }) {
  return {
    address,
    topics,
    data,
    blockNumber: BLOCK_NUMBER,
    blockHash: BLOCK_HASH,
    blockTimestamp: BLOCK_TIMESTAMP,
    transactionHash: hash,
    transactionIndex: '0x0',
    logIndex: `0x${index.toString(16)}`,
    removed: false,
  }
}

function wireFrame(mode) {
  if (mode === 'proof') {
    // secp256k1 verifier: claim (k=32, m=32, key, msg) followed by the 65-byte proof.
    return {
      mode: MODE.proof,
      flags: '0x0',
      target: '0x00000000000000000000000000000000000081a1',
      executionGas: '0xbb8',
      stateGas: '0x0',
      value: '0x0',
      data: `0x2020${'00'.repeat(12)}${SENDER.slice(2)}${'00'.repeat(32)}00${'05'.repeat(64)}`,
    }
  }
  return {
    mode: MODE[mode],
    flags: mode === 'verify' ? '0x3' : '0x0',
    target: mode === 'verify' ? null : TARGET,
    executionGas: '0x2710',
    stateGas: '0x0',
    value: '0x0',
    data: '0x',
  }
}

/**
 * One frame transaction and its receipt.
 *
 * @param {Array<[mode: string, outcome: string]>} frames
 */
export function frameCase(n, frames, { payer = SENDER, logsByFrame = {} } = {}) {
  const hash = hashFor(n)
  let logIndex = 0
  const frameReceipts = frames.map(([, outcome], i) => {
    const logs =
      outcome === 'succeeded'
        ? (logsByFrame[i] || []).map((log) => frameLog({ ...log, hash, index: logIndex++ }))
        : []
    const used = outcome === 'skipped' ? '0x0' : '0x5208'
    return {
      status: STATUS_OF[outcome],
      outcome,
      gasUsed: used,
      executionGasUsed: used,
      stateGasUsed: '0x0',
      logs,
    }
  })
  const transaction = {
    type: '0x6',
    chainId: '0x89',
    nonce: '0x1',
    nonceKeys: [],
    from: SENDER,
    frames: frames.map(([mode]) => wireFrame(mode)),
    maxPriorityFeePerGas: '0x3',
    maxFee: '0xf4240',
    maxFeePerBlobGas: '0x0',
    blobVersionedHashes: [],
    hash,
    blockHash: BLOCK_HASH,
    blockNumber: BLOCK_NUMBER,
    blockTimestamp: BLOCK_TIMESTAMP,
    transactionIndex: '0x0',
  }
  const receipt = {
    type: '0x6',
    transactionHash: hash,
    transactionIndex: '0x0',
    blockHash: BLOCK_HASH,
    blockNumber: BLOCK_NUMBER,
    from: SENDER,
    to: null,
    cumulativeGasUsed: '0x1d4c0',
    gasUsed: '0x1d4c0',
    contractAddress: null,
    logs: frameReceipts.flatMap((f) => f.logs),
    logsBloom: ZERO_BLOOM,
    status: frameReceipts.every((f) => f.status === '0x1') ? '0x1' : '0x0',
    payer,
    frameReceipts,
    effectiveGasPrice: '0x3b9aca00',
  }
  return { hash, transaction, receipt }
}

/** A SENDER frame took effect and a later one failed: step 3 of 4 succeeded, step 4 failed. */
export const PARTIAL = frameCase(
  1,
  [['verify', 'succeeded'], ['verify', 'succeeded'], ['sender', 'succeeded'], ['sender', 'failed']],
  { logsByFrame: { 2: [{}] } },
)

/** Only validation succeeded. Nothing took effect. */
export const FULLY_FAILED = frameCase(2, [['verify', 'succeeded'], ['sender', 'failed']])

/** The only successes are PROOF and VERIFY frames, which cannot change state. */
export const PROOF_AND_VERIFY_ONLY = frameCase(3, [
  ['proof', 'succeeded'],
  ['verify', 'succeeded'],
  ['sender', 'failed'],
  ['default', 'skipped'],
])

/** An atomic batch: the first frame ran (status 1) and was undone by the second. */
export const ROLLED_BACK = frameCase(4, [['verify', 'succeeded'], ['sender', 'rolledBack'], ['sender', 'failed']])

/** Somebody else paid, and everything succeeded. */
export const SPONSORED = frameCase(5, [['verify', 'succeeded'], ['sender', 'succeeded']], { payer: SPONSOR })

/** A failed receipt whose frame results did not come back. */
export const MISSING_FRAME_DATA = (() => {
  const c = frameCase(6, [['verify', 'succeeded'], ['sender', 'succeeded'], ['sender', 'failed']])
  const receipt = { ...c.receipt }
  delete receipt.frameReceipts
  return { ...c, receipt }
})()

/** fukuii d3e71bf: frame receipts with `status` and no `outcome`. */
export const FUKUII_NO_OUTCOME = (() => {
  const c = frameCase(7, [['verify', 'succeeded'], ['sender', 'succeeded'], ['sender', 'failed']])
  return {
    ...c,
    receipt: {
      ...c.receipt,
      // eslint-disable-next-line no-unused-vars
      frameReceipts: c.receipt.frameReceipts.map(({ outcome, ...rest }) => rest),
    },
  }
})()

/** A block holding a frame transaction and one of a type nobody has defined yet. */
export const BLOCK_WITH_FRAME_TX = {
  number: BLOCK_NUMBER,
  hash: BLOCK_HASH,
  parentHash: `0x${'b0'.repeat(32)}`,
  timestamp: BLOCK_TIMESTAMP,
  gasUsed: '0x1d4c0',
  gasLimit: '0x1c9c380',
  miner: SPONSOR,
  difficulty: '0x0',
  nonce: '0x0000000000000000',
  extraData: '0x',
  baseFeePerGas: '0x7',
  transactions: [
    PARTIAL.transaction,
    { type: '0x7f', hash: hashFor(0x7f), from: SENDER, nonce: '0x2' },
  ],
}

export const ALL_CASES = [
  PARTIAL,
  FULLY_FAILED,
  PROOF_AND_VERIFY_ONLY,
  ROLLED_BACK,
  SPONSORED,
  MISSING_FRAME_DATA,
  FUKUII_NO_OUTCOME,
]

/** The sentence, and the error a send rail throws with it — for surface tests. */
export const INCOMPLETE_SENTENCE =
  'Part of this transaction went through. Step 1 of 2 succeeded; step 2 of 2 failed.'
export const incompleteError = () =>
  Object.assign(new Error(INCOMPLETE_SENTENCE), { code: 'PARTIAL_EXECUTION' })
