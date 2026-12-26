const { test } = require('node:test');
const assert = require('node:assert');
const { describeStatus, describeFrames, scanRecentBlocks } = require('../../utils/raw-chain-reads');

const failedFrameReceipt = {
  type: '0x6',
  status: '0x0',
  frameReceipts: [{ outcome: 'succeeded' }, { outcome: 'failed' }],
};

test('a block that cannot be read is named, and the others are still visited', async () => {
  const provider = {
    send: async (_method, [hex]) => {
      if (hex === '0x9') throw new Error('rpc down');
      if (hex === '0x8') return null;
      return { transactions: [{ hash: hex, type: '0x6' }] };
    },
  };
  const seen = [];
  const { unread } = await scanRecentBlocks(provider, { head: 10, count: 4, visit: async (tx) => seen.push(tx.hash) });
  assert.deepStrictEqual(unread, [9, 8]);
  assert.deepStrictEqual(seen, ['0xa', '0x7']);
});

test('a failed frame transaction is not called reverted', () => {
  assert.strictEqual(describeStatus(failedFrameReceipt), 'DID NOT FULLY SUCCEED (see frames)');
  assert.strictEqual(describeStatus({ type: '0x2', status: '0x0' }), 'REVERTED');
  assert.strictEqual(describeStatus({}), 'UNKNOWN (no status)');
});

test('frames are listed by mode, or said to be unreadable', () => {
  assert.deepStrictEqual(describeFrames(failedFrameReceipt, { frames: [{ mode: '0x2' }, { mode: '0x2' }] }), [
    'Frame 1 of 2: sender, succeeded',
    'Frame 2 of 2: sender, failed',
  ]);
  assert.match(describeFrames({ status: '0x0' }, { frames: [] })[0], /could not be read/);
});
