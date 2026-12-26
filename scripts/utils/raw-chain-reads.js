/**
 * Raw JSON-RPC reads for the operator scripts (spec 126, T023).
 *
 * ethers throws on a frame transaction (type 6) — it has no `gas`, `value` or `input` — and on any
 * block that carries one, so these scripts read the wire objects themselves. A number that is not
 * there is `null`, never 0.
 */

const FRAME_TX_TYPE = 6;
const MODES = ['default', 'verify', 'sender', 'proof'];

const num = (hex) => (hex == null ? null : BigInt(hex));
const isFrameTx = (value) => value?.type != null && Number(value.type) === FRAME_TX_TYPE;

const rawReceipt = (provider, hash) => provider.send('eth_getTransactionReceipt', [hash]);
const rawTransaction = (provider, hash) => provider.send('eth_getTransactionByHash', [hash]);

/**
 * One line for what a receipt says happened. A failed frame transaction is never called reverted:
 * an earlier frame may have taken effect.
 */
function describeStatus(receipt) {
  if (receipt?.status == null) return 'UNKNOWN (no status)';
  if (Number(receipt.status) === 1) return 'SUCCESS';
  return isFrameTx(receipt) ? 'DID NOT FULLY SUCCEED (see frames)' : 'REVERTED';
}

/** One line per frame of a type-6 receipt; a single line saying so when they cannot be read. */
function describeFrames(receipt, transaction) {
  const results = receipt?.frameReceipts;
  const declared = transaction?.frames;
  if (!Array.isArray(results) || !Array.isArray(declared) || results.length !== declared.length) {
    return ['Frames: could not be read, so which parts took effect is unknown.'];
  }
  return results.map((result, i) => {
    const mode = declared[i]?.mode == null ? 'unknown mode' : (MODES[Number(declared[i].mode)] ?? 'unknown mode');
    return `Frame ${i + 1} of ${results.length}: ${mode}, ${result.outcome ?? 'outcome not stated'}`;
  });
}

/**
 * Walk the last `count` blocks and hand every transaction to `visit`.
 * @returns {Promise<{unread: number[]}>} the blocks that could not be read, newest first
 */
async function scanRecentBlocks(provider, { head, count, visit }) {
  const unread = [];
  for (let n = head; n > head - count && n > 0; n--) {
    let block = null;
    try {
      block = await provider.send('eth_getBlockByNumber', [`0x${n.toString(16)}`, true]);
    } catch {
      block = null;
    }
    if (!Array.isArray(block?.transactions)) {
      unread.push(n);
      continue;
    }
    for (const transaction of block.transactions) {
      await visit(transaction, n);
    }
  }
  return { unread };
}

module.exports = { num, isFrameTx, rawReceipt, rawTransaction, describeStatus, describeFrames, scanRecentBlocks };
