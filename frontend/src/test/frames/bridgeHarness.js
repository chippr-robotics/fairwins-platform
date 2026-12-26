import { ZeroAddress } from 'ethers'
import { encodeEventLog } from '../helpers/encodeEventLog'
import { readOnChainEvidence, SPOKE_POOL_ABI } from '../../lib/bridge/bridgeStatus'

const A = '0x1111111111111111111111111111111111111111'

/** The origin half of the on-chain evidence for one mined receipt. */
export function checkReads(receipt, { deposit = false } = {}) {
  const logs = deposit
    ? [encodeEventLog(SPOKE_POOL_ABI, 'V3FundsDeposited', [A, A, 10n, 9n, 137, 7, 1, 2, 0, A, A, ZeroAddress, '0x'])]
    : (receipt.logs ?? [])
  return readOnChainEvidence({
    originChainId: 42161,
    destinationChainId: 137,
    depositId: 7,
    srcTxHash: `0x${'11'.repeat(32)}`,
    originProvider: { getTransactionReceipt: async () => ({ ...receipt, logs }) },
    destinationProvider: { getBlockNumber: async () => 0, getLogs: async () => [] },
  })
}
