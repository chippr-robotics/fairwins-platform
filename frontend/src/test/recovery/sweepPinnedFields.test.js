/**
 * What a recovered account's transfers are SIGNED with, when the node tries to choose.
 *
 * viem asks the node for `eth_fillTransaction` whenever a nonce, gas limit or fee is left blank, and
 * signs what it answers. The node is whatever endpoint the member's network setting points at, so a
 * blank field is a number somebody else picks. Here the node answers every blank with an inflated
 * one, and the assertions read the raw transactions it was handed.
 */
import { describe, it, expect, vi } from 'vitest'
import { concat, createPublicClient, custom, decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, parseTransaction } from 'viem'
import { quoteAllAssets, sweepAllAssets } from '../../lib/recovery/legacyKeys'

vi.mock('../../config/assetTaxonomy', () => ({
  getPortfolioRegistry: () => [
    { id: 'native', kind: 'native', address: null, symbol: 'COIN', decimals: 18 },
    { id: 'aaa', kind: 'erc20', address: '0x' + 'a'.repeat(40), symbol: 'AAA', decimals: 6 },
    { id: 'bbb', kind: 'erc20', address: '0x' + 'b'.repeat(40), symbol: 'BBB', decimals: 18 },
  ],
}))

// Well-known hardhat test key — nothing secret.
const PK = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
const FROM = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const TO = '0x' + 'd'.repeat(40)
const AAA = '0x' + 'a'.repeat(40)
const BBB = '0x' + 'b'.repeat(40)
const PRICE = 2_000_000_000n
const TIP = 1_000_000n
const BALANCE = 10n ** 18n
const TOKEN_GAS = 60_000n
const INFLATED_GAS = 10_000_000n
const INFLATED_FEE = PRICE * 1000n
const CONTRACT_CODE = '0x6001'
const ORACLE = '0x420000000000000000000000000000000000000f'
const ORACLE_ABI = parseAbi(['function getL1Fee(bytes) view returns (uint256)'])
const hex = (v) => `0x${BigInt(v).toString(16)}`

/**
 * A node that fills every blank with an inflated number and leaves what was stated alone.
 *
 * `legacy` is a chain with no base fee. `gasFor` is the estimate, by recipient. `feeAnswers: false`
 * is a node that will not say what the fee is but still offers to fill one in. `rejects` is a
 * recipient whose transactions the node will not accept.
 *
 * `says` is what it answers NOW, and a test changes it between the quote and the sweep: a price
 * multiplier, called once per fee read; the gas estimate for sending coin (null: it will not say);
 * the destination's code (null: it will not say); the assets whose balance it will not read, by
 * address or 'coin'; and the Ethereum data fee of a transaction, given the transaction (null: it
 * will not say). `l1Charged` is the data fee its receipts report. `asked` is every transaction the
 * oracle was asked to price.
 */
function makeNode({ chainId, legacy = false, gasFor = () => TOKEN_GAS, feeAnswers = true, rejects = null, l1Charged = null }) {
  const sent = []
  const raw = []
  const asked = []
  const fills = []
  const hashes = new Set()
  const says = { priceTimes: () => 1n, coinGas: 21_000n, code: '0x', unread: [], l1Fee: null }
  let times = 1n
  const refuse = (method) => {
    throw Object.assign(new Error(`the method ${method} does not exist`), { code: -32601 })
  }
  const request = async ({ method, params }) => {
    switch (method) {
      case 'eth_chainId': return hex(chainId)
      case 'eth_blockNumber': return '0x64'
      case 'eth_getBalance': return says.unread.includes('coin') ? refuse(method) : hex(BALANCE)
      case 'eth_getCode': return says.code ?? refuse(method)
      case 'eth_getTransactionCount': return '0x7'
      case 'eth_gasPrice': return feeAnswers ? hex(PRICE * (legacy ? times : 1n)) : refuse(method)
      case 'eth_maxPriorityFeePerGas': return legacy ? refuse(method) : hex(TIP)
      case 'eth_getBlockByNumber':
        if (!feeAnswers) return refuse(method)
        times = says.priceTimes()
        return { number: '0x64', timestamp: '0x1', transactions: [], ...(legacy ? {} : { baseFeePerGas: hex((PRICE * times - TIP) / 2n) }) }
      case 'eth_call': {
        const to = params[0].to.toLowerCase()
        if (to !== ORACLE) {
          return says.unread.includes(to) ? refuse(method) : encodeAbiParameters([{ type: 'uint256' }], [500n])
        }
        const [tx] = decodeFunctionData({ abi: ORACLE_ABI, data: params[0].data }).args
        asked.push(parseTransaction(tx))
        return says.l1Fee ? encodeAbiParameters([{ type: 'uint256' }], [says.l1Fee(asked.at(-1))]) : refuse(method)
      }
      case 'eth_estimateGas': {
        const { to, data } = params[0]
        if (data) return hex(gasFor(to.toLowerCase()))
        return says.coinGas == null ? refuse(method) : hex(says.coinGas)
      }
      case 'eth_fillTransaction': {
        fills.push(params[0])
        const { data, ...asked } = params[0]
        const fees = legacy
          ? { type: '0x0', gasPrice: hex(INFLATED_FEE) }
          : { type: '0x2', maxFeePerGas: hex(INFLATED_FEE), maxPriorityFeePerGas: hex(INFLATED_FEE) }
        return { raw: '0x', tx: { chainId: hex(chainId), gas: hex(INFLATED_GAS), ...fees, input: data ?? '0x', ...asked } }
      }
      case 'eth_sendRawTransaction': {
        if (rejects && parseTransaction(params[0]).to?.toLowerCase() === rejects) {
          throw Object.assign(new Error('transaction underpriced'), { code: -32000 })
        }
        const hash = keccak256(params[0])
        sent.push(parseTransaction(params[0]))
        raw.push(params[0])
        hashes.add(hash)
        return hash
      }
      case 'eth_getTransactionByHash': return null
      case 'eth_getTransactionReceipt':
        return hashes.has(params[0])
          ? {
              transactionHash: params[0], transactionIndex: '0x0', blockHash: '0x' + 'cd'.repeat(32), blockNumber: '0x65',
              from: FROM, to: TO, cumulativeGasUsed: '0x0', gasUsed: '0x0', contractAddress: null, logs: [],
              logsBloom: '0x' + '00'.repeat(256), status: '0x1', type: '0x2', effectiveGasPrice: hex(PRICE),
              ...(l1Charged != null && { l1Fee: hex(l1Charged) }),
            }
          : null
      default: return refuse(method)
    }
  }
  const client = createPublicClient({
    chain: { id: chainId, name: `chain-${chainId}`, nativeCurrency: { name: 'Coin', symbol: 'COIN', decimals: 18 }, rpcUrls: { default: { http: ['http://node'] } } },
    transport: custom({ request }, { retryCount: 0 }),
  })
  return { client, sent, raw, asked, fills, says }
}

const args = (node, chainId) => ({ kind: 'privateKey', secret: PK, to: TO, chainId, client: node.client })
/** Quote, as the panel does, let the node change its mind, then sweep with that quote. */
const sweep = async (node, chainId, { change = () => {}, ...extra } = {}) => {
  const request = { ...args(node, chainId), ...extra }
  const quoted = await quoteAllAssets(request)
  change(node.says)
  return sweepAllAssets({ ...request, quoted })
}
const statuses = (outcomes) => outcomes.map((o) => `${o.asset.symbol}:${o.status}`)
const feesOn = (legacy) =>
  legacy ? { type: 'legacy', gasPrice: PRICE } : { type: 'eip1559', maxFeePerGas: PRICE, maxPriorityFeePerGas: TIP }

const CHAINS = [
  ['Ethereum', 1, false],
  ['Polygon', 137, false],
  ['Ethereum Classic', 61, true],
  ['Mordor', 63, true],
]

describe.each(CHAINS)('a node that inflates blank fields, on %s', (_name, chainId, legacy) => {
  it('signs every sweep leg with the sweep’s own gas limit and fee', async () => {
    const node = makeNode({ chainId, legacy })
    const outcomes = await sweep(node, chainId)

    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:sent'])
    const coinGas = (21_000n * 12n) / 10n
    expect(node.sent).toMatchObject([
      { chainId, to: AAA, nonce: 7, gas: TOKEN_GAS, ...feesOn(legacy) },
      { chainId, to: BBB, nonce: 8, gas: TOKEN_GAS, ...feesOn(legacy) },
      { chainId, to: TO, nonce: 9, gas: coinGas, value: BALANCE - coinGas * PRICE, ...feesOn(legacy) },
    ])
    expect(node.fills, 'nothing was left for the node to fill').toEqual([])
  })

  it('signs nothing when the node will not say what the fee is', async () => {
    const node = makeNode({ chainId, legacy, feeAnswers: false })
    const outcomes = await sweep(node, chainId)

    expect(node.sent).toEqual([])
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:failed', 'COIN:failed'])
    for (const { error, reason } of outcomes) {
      expect(error).toMatch(/did not say what its fee is, so nothing has been sent/)
      expect(reason).toBe('no-fee')
    }
  })
})

describe('the ceiling on a token transfer’s gas estimate', () => {
  it('fails only the asset whose estimate is above it, and uses no nonce for it', async () => {
    const node = makeNode({ chainId: 1, gasFor: (to) => (to === AAA ? 500_001n : TOKEN_GAS) })
    const outcomes = await sweep(node, 1)

    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(outcomes[0].error).toMatch(/far more gas than a token transfer needs, so nothing has been sent for this asset/)
    expect(outcomes[0].reason).toBe('gas-too-high')
    expect(outcomes[0].detail.gasLimit).toBeUndefined()
    expect(node.sent.map((t) => [t.to, t.nonce])).toEqual([[BBB, 7], [TO, 8]])
  })

  it('signs an estimate exactly at the ceiling', async () => {
    const node = makeNode({ chainId: 1, gasFor: () => 500_000n })
    await sweep(node, 1)
    expect(node.sent.map((t) => t.gas)).toEqual([500_000n, 500_000n, 25_200n])
  })

  // Arbitrum's estimate includes the cost of posting to Ethereum, so its ceiling is higher.
  it('allows a larger estimate on Arbitrum, and still has a ceiling there', async () => {
    const node = makeNode({ chainId: 42161, gasFor: (to) => (to === AAA ? 5_000_001n : 2_000_000n) })
    const outcomes = await sweep(node, 42161)
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(node.sent[0]).toMatchObject({ to: BBB, gas: 2_000_000n })
  })

  it('takes the chain from the connection when the caller names none', async () => {
    const node = makeNode({ chainId: 42161, gasFor: () => 2_000_000n })
    const outcomes = await sweep(node, 42161, { chainId: undefined })
    expect(outcomes.filter((o) => /far more gas/.test(o.error ?? ''))).toEqual([])
  })
})

describe('a token leg the node will not accept', () => {
  it('reports the gas limit it was signed with', async () => {
    const node = makeNode({ chainId: 1, rejects: AAA })
    const outcomes = await sweep(node, 1)
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(outcomes[0].reason).toBe('failed')
    expect(outcomes[0].detail.gasLimit).toBe(String(TOKEN_GAS))
  })
})

/*
 * The bound: what the member was shown before confirming limits what is signed after.
 *
 * Prices here are PRICE times a whole number, so a rise is 2x or more and the limit is 1.5x.
 */
describe.each(CHAINS)('the fee the member was shown, on %s', (_name, chainId, legacy) => {
  it('signs nothing when the price is above the limit, and names both amounts', async () => {
    const node = makeNode({ chainId, legacy })
    const outcomes = await sweep(node, chainId, { change: (says) => { says.priceTimes = () => 1000n } })

    expect(node.sent).toEqual([])
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:failed', 'COIN:failed'])
    // 60,000 gas at 2,000 gwei now, against 60,000 gas at 2 gwei and half as much again.
    expect(outcomes[0].error).toBe(
      'The network fee for this asset rose to 0.12 COIN. The limit when you checked was 0.00018 COIN, so nothing has been sent for it. Check balances again to see the new fee.',
    )
    expect(outcomes.map((o) => o.reason)).toEqual(Array(3).fill('fee-above-limit'))
    // 25,200 gas for the coin.
    expect(outcomes[2].error).toMatch(/rose to 0\.0504 COIN\. The limit when you checked was 0\.0000756 COIN/)
  })

  it('fails only the leg that read an absurd price; the legs behind it are signed at the shown price', async () => {
    const node = makeNode({ chainId, legacy })
    let reads = 0
    const outcomes = await sweep(node, chainId, { change: (says) => { says.priceTimes = () => (reads++ === 0 ? 1000n : 1n) } })

    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(node.sent).toMatchObject([
      { to: BBB, nonce: 7, ...feesOn(legacy) },
      { to: TO, nonce: 8, ...feesOn(legacy) },
    ])
  })
})

describe('the limit itself', () => {
  const quoteAt = async (node, change) => {
    const quoted = await quoteAllAssets(args(node, 1))
    change?.(quoted)
    return sweepAllAssets({ ...args(node, 1), quoted })
  }

  it('is half as much again as each leg’s estimate, and the total shown adds them up', async () => {
    const quoted = await quoteAllAssets(args(makeNode({ chainId: 1 }), 1))
    const estimate = [TOKEN_GAS * PRICE, TOKEN_GAS * PRICE, 25_200n * PRICE]
    expect(quoted.holdings.map((h) => h.fee)).toEqual(estimate)
    expect(quoted.networkFee).toBe(estimate[0] + estimate[1] + estimate[2])
    expect(quoted.networkFeeLimit).toBe((quoted.networkFee * 3n) / 2n)
  })

  it('bounds the total of what was signed, whichever of gas and price rose', async () => {
    // Gas up by exactly half, price unchanged: the last amount that is allowed.
    let tokenGas = TOKEN_GAS
    const node = makeNode({ chainId: 1, gasFor: () => tokenGas })
    node.says.code = CONTRACT_CODE
    const quoted = await quoteAllAssets(args(node, 1))
    tokenGas = (TOKEN_GAS * 3n) / 2n
    node.says.coinGas = 31_500n
    const outcomes = await sweepAllAssets({ ...args(node, 1), quoted })

    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:sent'])
    const signed = node.sent.reduce((sum, t) => sum + t.gas * t.maxFeePerGas, 0n)
    expect(signed).toBe(quoted.networkFeeLimit)
  })

  it('refuses one wei above it', async () => {
    const node = makeNode({ chainId: 1 })
    const outcomes = await quoteAt(node, (q) => { q.holdings[0].feeLimit = TOKEN_GAS * PRICE - 1n })
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(node.sent.map((t) => t.to)).toEqual([BBB, TO])
  })

  it('does not send an asset that had no fee on the screen', async () => {
    const node = makeNode({ chainId: 1 })
    const outcomes = await quoteAt(node, (q) => { q.holdings.shift() })
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(outcomes[0].error).toMatch(/No network fee was shown for this asset, so nothing has been sent/)
    expect(outcomes[0].reason).toBe('no-fee')
  })

  it.each([
    ['no quote', { quoted: undefined }],
    ['the quote of another account', (quoted) => ({ quoted: { ...quoted, from: '0x' + 'e'.repeat(40) } })],
    ['another destination', { to: '0x' + 'e'.repeat(40) }],
    ['another network', { chainId: 137 }],
  ])('signs nothing with %s', async (_what, change) => {
    const node = makeNode({ chainId: 1 })
    const quoted = await quoteAllAssets(args(node, 1))
    await expect(sweepAllAssets({ ...args(node, 1), quoted, ...(typeof change === 'function' ? change(quoted) : change) })).rejects.toThrow(/Nothing has been sent/)
    expect(node.sent).toEqual([])
  })
})

describe('the gas estimate for sending coin', () => {
  it('fails the coin, rather than leaving some behind, when it rises after the quote', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.code = CONTRACT_CODE
    const outcomes = await sweep(node, 1, { change: (says) => { says.coinGas = 90_000n } })
    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:failed'])
    expect(node.sent.map((t) => t.to)).toEqual([AAA, BBB])
  })

  it('fails the coin above the ceiling even when that is what was quoted', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.code = CONTRACT_CODE
    node.says.coinGas = 100_001n
    const outcomes = await sweep(node, 1)
    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:failed'])
    expect(outcomes[2].reason).toBe('gas-too-high')
    expect(outcomes[2].error).toMatch(/far more gas than sending coin needs, so nothing has been sent for this asset/)
    expect(node.sent.map((t) => t.to)).toEqual([AAA, BBB])
  })

  it('fails the coin, not "skipped", when an inflated price would eat the whole balance', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.code = CONTRACT_CODE
    const outcomes = await sweep(node, 1, { change: (says) => { says.priceTimes = () => 10n ** 9n } })
    expect(statuses(outcomes)[2]).toBe('COIN:failed')
  })

  it.each([[1, 100_000n], [42161, 1_000_000n]])('signs an estimate exactly at the ceiling on chain %i', async (chainId, gas) => {
    const node = makeNode({ chainId })
    node.says.code = CONTRACT_CODE
    node.says.coinGas = gas
    await sweep(node, chainId)
    expect(node.sent[2]).toMatchObject({ to: TO, gas: (gas * 12n) / 10n })
  })
})

describe('the gas for sending coin, by destination', () => {
  const coinOf = (quoted) => quoted.holdings.find((h) => h.asset.kind === 'native')

  it('is 21,000 and padding for an address with no code, without asking for an estimate', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.coinGas = null
    const outcomes = await sweep(node, 1)
    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:sent'])
    expect(node.sent[2]).toMatchObject({ to: TO, gas: 25_200n })
  })

  it('is always asked for on Arbitrum, where an ordinary address takes more than 21,000', async () => {
    const node = makeNode({ chainId: 42161 })
    node.says.coinGas = 300_000n
    await sweep(node, 42161)
    expect(node.sent[2]).toMatchObject({ to: TO, gas: 360_000n })

    node.says.coinGas = null
    expect(coinOf(await quoteAllAssets(args(node, 42161))).fee).toBeNull()
  })

  it.each([
    ['a contract whose estimate failed', (says) => { says.code = CONTRACT_CODE; says.coinGas = null }, /could not work out the gas for this transfer.*Nothing has been sent/],
    ['an address whose code could not be read', (says) => { says.code = null }, /could not say whether the destination is a contract, so nothing has been sent/],
  ])('is not guessed for %s: no fee in the quote, and only the coin stays', async (_what, change, sentence) => {
    const before = makeNode({ chainId: 1 })
    change(before.says)
    const quoted = await quoteAllAssets(args(before, 1))
    expect(coinOf(quoted)).toMatchObject({ balance: BALANCE, fee: null, feeLimit: null })
    expect(quoted.networkFee).toBe(2n * TOKEN_GAS * PRICE)

    // The same when it happens after the member saw a fee.
    const after = makeNode({ chainId: 1 })
    const outcomes = await sweep(after, 1, { change })
    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:failed'])
    expect(outcomes[2].error).toMatch(sentence)
    expect(outcomes[2].reason).toBe('no-fee')
    expect(after.sent.map((t) => t.to)).toEqual([AAA, BBB])
  })
})

describe('a token the coin can just pay for, on a network with a data fee', () => {
  // The coin is 1. The data fee is 0.9, and 1.35 with its margin, which the node does not ask for.
  it('is not blocked by the margin; the next one is, by the first one’s fee', async () => {
    const node = makeNode({ chainId: 10 })
    node.says.l1Fee = () => (BALANCE * 9n) / 10n
    const quoted = await quoteAllAssets(args(node, 10))
    expect(quoted.holdings.map((h) => `${h.asset.symbol}:${h.blocked}`)).toEqual(['AAA:null', 'BBB:below-fee', 'COIN:below-fee'])
  })
})

describe('a balance that could not be read', () => {
  it('is named in the quote, not left out as if it were empty', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.unread = [AAA]
    const quoted = await quoteAllAssets(args(node, 1))
    expect(quoted.unread.map((a) => a.symbol)).toEqual(['AAA'])
    expect(quoted.holdings.map((h) => h.asset.symbol)).toEqual(['BBB', 'COIN'])
    expect(quoted.hasNative).toBe(true)
  })

  it('leaves the coin unknown, which is not the same as none', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.unread = ['coin']
    const quoted = await quoteAllAssets(args(node, 1))
    expect(quoted.hasNative).toBeNull()
    expect(quoted.holdings.map((h) => h.blocked)).toEqual([null, null])
    expect(quoted.unread.map((a) => a.symbol)).toEqual(['COIN'])
  })

  it.each([[AAA, 0], ['coin', 2]])('fails only that asset when %s was read for the quote and cannot be now', async (which, at) => {
    const node = makeNode({ chainId: 1 })
    const outcomes = await sweep(node, 1, { change: (says) => { says.unread = [which] } })
    expect(outcomes.map((o) => o.status)).toEqual([0, 1, 2].map((i) => (i === at ? 'failed' : 'sent')))
    expect(outcomes[at].reason).toBe('unread')
    expect(outcomes[at].error).toMatch(/balance could not be read, so nothing has been sent for this asset/)
    expect(node.sent.map((t) => t.to)).toEqual([AAA, BBB, TO].filter((_, i) => i !== at))
    expect(node.sent.map((t) => t.nonce)).toEqual([7, 8])
  })

  it('does not send an asset the quote could not read, even when it can be read now', async () => {
    const node = makeNode({ chainId: 1 })
    node.says.unread = [AAA]
    const outcomes = await sweep(node, 1, { change: (says) => { says.unread = [] } })
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(outcomes[0].error).toMatch(/No network fee was shown/)
  })

  it('does not report an unread coin balance as 0 in another asset’s diagnostics', async () => {
    const node = makeNode({ chainId: 1, rejects: AAA })
    const outcomes = await sweep(node, 1, { change: (says) => { says.unread = ['coin'] } })
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:failed'])
    expect(outcomes[0].detail).not.toHaveProperty('coinBalance')
  })
})

/*
 * Optimism and Base: a second fee, for posting to Ethereum, taken from the sender's coin on top of
 * gas times price. The node here prices it through the chain's own oracle contract.
 */
describe.each([['Optimism', 10], ['Base', 8453]])('the Ethereum data fee on %s', (_name, chainId) => {
  const L1 = 40_000_000_000_000n
  const SET_ASIDE = (L1 * 3n) / 2n
  const COIN_GAS = 25_200n
  const opNode = (options = {}) => {
    const node = makeNode({ chainId, ...options })
    node.says.l1Fee = () => L1
    return node
  }

  it('is in every fee and limit shown, and asked for the transfer that will be sent', async () => {
    const node = opNode()
    const quoted = await quoteAllAssets(args(node, chainId))
    const fees = [TOKEN_GAS * PRICE + SET_ASIDE, TOKEN_GAS * PRICE + SET_ASIDE, COIN_GAS * PRICE + SET_ASIDE]
    expect(quoted.holdings.map((h) => h.fee)).toEqual(fees)
    expect(quoted.holdings.map((h) => h.feeLimit)).toEqual(fees.map((f) => (f * 3n) / 2n))
    expect(quoted.networkFee).toBe(fees[0] + fees[1] + fees[2])
    expect(quoted.nativeGasReserve).toBe(fees[2])
    expect(quoted.hasL1DataFee).toBe(true)

    const asked = Object.fromEntries(node.asked.map((t) => [t.to, t]))
    expect(Object.keys(asked).sort()).toEqual([AAA, BBB, TO])
    expect(asked[TO]).toMatchObject({ chainId, value: BALANCE })
    await sweepAllAssets({ ...args(node, chainId), quoted })
    expect(asked[AAA].data).toBe(node.sent[0].data)
    // Asked again for the coin with what is left once the token transfers are paid for.
    expect(node.asked.at(-1)).toMatchObject({ to: TO, value: BALANCE - 2n * SET_ASIDE })
  })

  it('is left behind by the coin transfer, so that the coin can pay all of it', async () => {
    const node = opNode({ l1Charged: 0n })
    expect(statuses(await sweep(node, chainId))).toEqual(['AAA:sent', 'BBB:sent', 'COIN:sent'])
    const [, , coin] = node.sent
    expect(coin.value).toBe(BALANCE - COIN_GAS * PRICE - SET_ASIDE)
    expect(coin.value + coin.gas * coin.maxFeePerGas + L1).toBeLessThan(BALANCE)
  })

  // The balance read never moves here, so only the sweep's own count knows what the tokens cost.
  it.each([
    ['as the receipt states it', L1, 2n * L1],
    ['at what was set aside, when the receipt does not say', null, 2n * SET_ASIDE],
  ])('of the token transfers is counted against the coin %s', async (_what, l1Charged, spent) => {
    const node = opNode({ l1Charged })
    await sweep(node, chainId)
    expect(node.sent[2].value).toBe(BALANCE - spent - COIN_GAS * PRICE - SET_ASIDE)
  })

  it('leaves an asset with no fee when it cannot be read, and sends nothing', async () => {
    const node = opNode()
    node.says.l1Fee = null
    const quoted = await quoteAllAssets(args(node, chainId))
    expect(quoted.holdings.map((h) => h.fee)).toEqual([null, null, null])
    expect(quoted.networkFee).toBe(0n)

    const late = opNode()
    const outcomes = await sweep(late, chainId, { change: (says) => { says.l1Fee = null } })
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:failed', 'COIN:failed'])
    for (const { error } of outcomes) expect(error).toMatch(/did not say what it charges to post this transfer to Ethereum, so nothing has been sent/)
    expect(late.sent).toEqual([])
  })

  it('fails only the asset whose data fee cannot be read', async () => {
    const node = opNode()
    const outcomes = await sweep(node, chainId, {
      change: (says) => { says.l1Fee = (tx) => { if (tx.to === AAA) throw new Error('no'); return L1 } },
    })
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:sent', 'COIN:sent'])
    expect(node.sent.map((t) => t.nonce)).toEqual([7, 8])
  })

  it('is held to the limit that was shown', async () => {
    const node = opNode()
    const outcomes = await sweep(node, chainId, { change: (says) => { says.l1Fee = () => L1 * 100n } })
    expect(node.sent).toEqual([])
    expect(statuses(outcomes)).toEqual(['AAA:failed', 'BBB:failed', 'COIN:failed'])
    // 60,000 gas at 2 gwei and 100 times the data fee with its margin.
    expect(outcomes[0].error).toMatch(/rose to 0\.00612 COIN/)
  })
})

describe('a chain with no Ethereum data fee', () => {
  /*
   * The keccak of every signed byte of one sweep, recorded from the code before the data fee and
   * the destination check existed. A difference is a change in what is signed there.
   */
  it.each([
    [1, false, '0x03a9d784b4233da8ec267c6ebb5a6dde4a3cc80b73fdfa6f48e6690f33936eed'],
    [137, false, '0x96f5ecccd7eb64d91179cf46383a5269e948dbae4e3d0a28486b6aa13cdb95c6'],
    [42161, false, '0xda2a27a312bd82d43752c71f863b3346d03a930e4339d3a95b8eb58d55144ec7'],
    [61, true, '0x27f15cd62e29f03f7cdfad3573b14d9236e45566efb8bb5351ca14e0c1cd3eeb'],
    [63, true, '0xd1f55c6c7eccb0829f10bd5beef7c9f63a565136465ffcbb0e720736bd574c59'],
  ])('signs on chain %i exactly what it signed before, and is never asked for one', async (chainId, legacy, digest) => {
    const node = makeNode({ chainId, legacy })
    node.says.l1Fee = () => 10n ** 15n
    expect((await quoteAllAssets(args(node, chainId))).hasL1DataFee).toBe(false)
    const outcomes = await sweep(node, chainId)
    expect(statuses(outcomes)).toEqual(['AAA:sent', 'BBB:sent', 'COIN:sent'])
    expect(keccak256(concat(node.raw))).toBe(digest)
    expect(node.asked).toEqual([])
  })
})
