import { describe, it, expect, vi, beforeEach } from 'vitest'
import { encodeErrorResult } from 'viem'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { HASH_PERP_ABI } from '../../abis/HashPerp'
import { normalizeAbi } from '../../lib/chains/readContract'
import { ACCOUNT, FACTORY, MARKET, PARAMS, OWNER } from './fixtures'

const addresses = vi.hoisted(() => ({ current: {} }))
const reads = vi.hoisted(() => ({ fn: null }))
const getBalance = vi.fn()

const blocks = vi.hoisted(() => ({ current: {} }))
vi.mock('../../config/contracts', () => ({
  getContractAddressForChain: (name) => addresses.current[name] ?? '',
  getDeploymentBlockForChain: (name) => blocks.current[name] ?? 0,
}))
vi.mock('../../lib/chains/readContract', async (importOriginal) => ({
  ...(await importOriginal()),
  readContract: (chainId, call) => reads.fn(chainId, call),
}))
const getBlockNumber = vi.fn()
vi.mock('../../lib/chains/publicClient', () => ({ getPublicClient: () => ({ getBalance, getBlockNumber }) }))
const scan = vi.hoisted(() => ({ fn: null, handle: null }))
vi.mock('../../lib/chains/eventScan', () => ({
  eventScanHandle: (chainId, target) => {
    scan.handle = { chainId, ...target }
    return { filters: { OpenRequested: () => 'OpenRequested' } }
  },
}))
vi.mock('../../lib/chain/logScan', () => ({ scanLogs: (args) => scan.fn(args) }))

const feeQuote = vi.hoisted(() => ({ fn: null }))
vi.mock('../../lib/fees/feeQuote', () => ({
  FEE_SERVICES: { HASHPERP_OPEN: '0xopen' },
  fetchFeeQuote: (args) => feeQuote.fn(args),
}))
vi.mock('../../utils/rpcProvider', () => ({ getReadProvider: () => ({}) }))

const { lookupPosition, readMarket, readOpenFeeQuote, readPositions, readTradingAccount, MAX_POSITION_PAGES } =
  await import('../../lib/hashperp/reads')

const MARKET_ADDRESS = '0x78F8f9de398516f1381DDefBFC367297Cc6FC737'

beforeEach(() => {
  addresses.current = { hashPerp: MARKET_ADDRESS, hashPerpAccountFactory: FACTORY }
  blocks.current = { hashPerp: 100 }
  getBalance.mockReset().mockResolvedValue(5n)
  getBlockNumber.mockReset().mockResolvedValue(700n)
  scan.fn = vi.fn(async () => ({ logs: [], complete: false, scannedTo: 0 }))
  scan.handle = null
})

describe('readMarket', () => {
  it('reads on the named chain', async () => {
    reads.fn = vi.fn(async (_c, { functionName }) =>
      ({ getMarket: MARKET, getParams: PARAMS, REQUEST_PRICE: 2n, MIN_SIZE: 1n })[functionName])
    const r = await readMarket(63)
    expect(r.status).toBe('read')
    expect(r.value.market).toBe(MARKET)
    expect(reads.fn.mock.calls.every(([c, call]) => c === 63 && call.address === MARKET_ADDRESS)).toBe(true)
  })

  it('is not-deployed with no address and unreadable on failure, neither with a value', async () => {
    reads.fn = async () => { throw new Error('rpc down') }
    const failed = await readMarket(63)
    expect(failed).toMatchObject({ status: 'unreadable', reason: 'rpc down' })
    expect(failed).not.toHaveProperty('value')
    addresses.current = {}
    expect((await readMarket(61)).status).toBe('not-deployed')
  })
})

describe('readTradingAccount', () => {
  const answer = (over = {}) => async (_c, { functionName, address }) => {
    const entry = { accountOf: ACCOUNT, owner: OWNER, balance: 9n, openTerms: [0, OWNER], ...over }[functionName]
    const value = typeof entry === 'function' ? entry(address) : entry
    if (value instanceof Error || value?.data) throw value
    return value
  }
  const OTHER = '0x00000000000000000000000000000000000000Bb'

  it('is not-deployed without a factory', async () => {
    addresses.current = { hashPerp: MARKET_ADDRESS }
    expect((await readTradingAccount(63, OWNER)).status).toBe('not-deployed')
  })

  it('reports no account as null with no invented balance', async () => {
    reads.fn = answer({ accountOf: '0x0000000000000000000000000000000000000000' })
    const r = await readTradingAccount(63, OWNER)
    expect(r.value).toMatchObject({ account: null, balance: null, openBlock: null, walletBalance: 5n })
  })

  it('carries a pause, and leaves an unread wallet balance null', async () => {
    getBalance.mockRejectedValue(new Error('x'))
    reads.fn = answer({
      openTerms: { data: encodeErrorResult({ abi: normalizeAbi(HASH_PERP_ACCOUNT_FACTORY_ABI), errorName: 'EnforcedPause' }) },
    })
    const r = await readTradingAccount(63, OWNER)
    expect(r.value).toMatchObject({ account: ACCOUNT, balance: 9n, openBlock: 'EnforcedPause', walletBalance: null })
  })

  it('is unreadable when the balance cannot be read', async () => {
    reads.fn = answer({ balance: new Error('down') })
    expect((await readTradingAccount(63, OWNER)).status).toBe('unreadable')
  })

  it('reports that the factory was asked', async () => {
    reads.fn = answer()
    expect((await readTradingAccount(63, OWNER)).value.factoryUnread).toBe(false)
  })

  it('uses no address the factory names until the account itself names the member', async () => {
    // `accountOf` is the factory's word. `owner()` is a fact about an immutable clone.
    const spy = vi.fn(answer())
    reads.fn = spy
    expect((await readTradingAccount(63, OWNER)).value.account).toBe(ACCOUNT)
    expect(spy.mock.calls.find(([, c]) => c.functionName === 'owner')[1].address).toBe(ACCOUNT)
    reads.fn = answer({ owner: OTHER })
    const refused = await readTradingAccount(63, OWNER)
    expect(refused.status).toBe('unreadable')
    expect(refused).not.toHaveProperty('value')
    reads.fn = answer({ owner: new Error('down') })
    expect((await readTradingAccount(63, OWNER)).status).toBe('unreadable')
  })

  describe('when the factory answers differently from a remembered account', () => {
    it('keeps the remembered account when the factory now says there is none', async () => {
      const spy = vi.fn(answer({ accountOf: '0x0000000000000000000000000000000000000000' }))
      reads.fn = spy
      const r = await readTradingAccount(63, OWNER, ACCOUNT)
      // Not "no account": the exits of an account that exists do not depend on the factory.
      expect(r.value).toMatchObject({ account: ACCOUNT, balance: 9n, factoryUnread: false, factoryDisagrees: true, openBlock: null })
      expect(spy.mock.calls.some(([, c]) => c.functionName === 'openTerms')).toBe(false)
    })

    it('keeps the remembered account when the factory names another address, and never asks that one', async () => {
      const spy = vi.fn(answer({ accountOf: OTHER }))
      reads.fn = spy
      const r = await readTradingAccount(63, OWNER, ACCOUNT)
      expect(r.value).toMatchObject({ account: ACCOUNT, factoryDisagrees: true })
      expect(spy.mock.calls.some(([, c]) => c.address === OTHER)).toBe(false)
    })

    it('agrees when the factory names the remembered account, in any letter case', async () => {
      reads.fn = answer({ accountOf: ACCOUNT.toLowerCase() })
      const r = await readTradingAccount(63, OWNER, ACCOUNT)
      expect(r.value).toMatchObject({ account: ACCOUNT, factoryDisagrees: false, factoryUnread: false })
    })

    it('drops a remembered address that does not name the member and takes the factory’s, checked the same way', async () => {
      reads.fn = answer({ accountOf: ACCOUNT, owner: (address) => (address === ACCOUNT ? OWNER : FACTORY) })
      const r = await readTradingAccount(63, OWNER, OTHER)
      expect(r.value).toMatchObject({ account: ACCOUNT, factoryDisagrees: false })
    })

    it('is unreadable when the remembered account cannot be asked who owns it', async () => {
      reads.fn = answer({ owner: new Error('down') })
      expect((await readTradingAccount(63, OWNER, ACCOUNT)).status).toBe('unreadable')
    })
  })

  describe('when the factory cannot be asked', () => {
    it('is unreadable with nothing remembered', async () => {
      reads.fn = answer({ accountOf: new Error('factory down') })
      expect(await readTradingAccount(63, OWNER)).toMatchObject({ status: 'unreadable', reason: 'factory down' })
    })

    it('uses the remembered account once the account itself names this owner, and offers no opening', async () => {
      const spy = vi.fn(answer({ accountOf: new Error('factory down'), owner: OWNER.toLowerCase() }))
      reads.fn = spy
      const r = await readTradingAccount(63, OWNER, ACCOUNT)
      expect(r.value).toMatchObject({ account: ACCOUNT, balance: 9n, factoryUnread: true, openBlock: null })
      // The owner was asked of the ACCOUNT, and the factory's terms were not asked at all.
      expect(spy.mock.calls.find(([, c]) => c.functionName === 'owner')[1].address).toBe(ACCOUNT)
      expect(spy.mock.calls.some(([, c]) => c.functionName === 'openTerms')).toBe(false)
    })

    it('refuses a remembered account that names another owner', async () => {
      reads.fn = answer({ accountOf: new Error('factory down'), owner: FACTORY })
      expect(await readTradingAccount(63, OWNER, ACCOUNT)).toMatchObject({ status: 'unreadable', reason: 'factory down' })
    })
  })
})

describe('readPositions', () => {
  const view = (id, owner, listIndex = id) => ({ id, position: { owner, listIndex } })
  const unknown = () => ({ data: encodeErrorResult({ abi: HASH_PERP_ABI, errorName: 'UnknownPosition', args: [1n] }) })
  /** A market of `total` positions where the account holds every 60th id; `listIndex === id`. */
  const market = (total, extra = {}) => async (_c, { functionName, args }) => {
    if (functionName === 'positionCount') return total
    if (functionName === 'getPosition') {
      const [id] = args
      if (extra[id] === null || id >= total) throw unknown()
      return (extra[id] ?? view(id, id % 60n === 0n ? ACCOUNT : OWNER)).position
    }
    const [offset, limit] = args
    const out = []
    for (let i = offset; i < offset + limit && i < total; i += 1n) out.push(extra[i] ?? view(i, i % 60n === 0n ? ACCOUNT : OWNER))
    return out
  }

  it('keeps only the account’s own, across pages', async () => {
    reads.fn = market(130n)
    const r = await readPositions(63, ACCOUNT)
    expect(r.value.rows.map((v) => v.id)).toEqual([0n, 60n, 120n])
    expect(r.value.partial).toBe(false)
    expect(scan.fn).not.toHaveBeenCalled()
  })

  it('reads every page at ONE block', async () => {
    const spy = vi.fn(market(130n))
    reads.fn = spy
    await readPositions(63, ACCOUNT)
    // The market moves its last entry into a closed slot: pages at different blocks can miss one.
    expect(spy.mock.calls.length).toBeGreaterThan(2)
    expect(spy.mock.calls.every(([, c]) => c.blockNumber === 700n)).toBe(true)
  })

  it('does not list a position twice', async () => {
    const twice = view(7n, ACCOUNT)
    reads.fn = async (_c, { functionName, args }) =>
      functionName === 'positionCount' ? 100n : args[0] === 0n ? [twice] : [twice]
    expect((await readPositions(63, ACCOUNT)).value.rows).toHaveLength(1)
  })

  describe('past the page bound', () => {
    it('is partial when the account’s own log could not be read whole', async () => {
      const spy = vi.fn(market(900n))
      reads.fn = spy
      const r = await readPositions(63, ACCOUNT)
      expect(r.value).toMatchObject({ partial: true, total: 900n, searched: 500n })
      expect(spy.mock.calls.filter(([, c]) => c.functionName === 'getPositions')).toHaveLength(MAX_POSITION_PAGES)
    })

    it('finds the rest by the numbers the ACCOUNT logged, and is then complete', async () => {
      reads.fn = vi.fn(market(900n))
      scan.fn = vi.fn(async () => ({
        // 60: already found by the scan. 600: past the bound. 840: past the bound and since closed.
        logs: [{ args: { id: 60n } }, { args: { id: 600n } }, { args: { id: 840n } }, { args: { id: 2000n } }],
        complete: true,
        scannedTo: 700,
      }))
      reads.fn = vi.fn(market(900n, { 840n: null }))
      const r = await readPositions(63, ACCOUNT)
      expect(r.value.partial).toBe(false)
      expect(r.value.rows.map((v) => v.id)).toEqual([0n, 60n, 120n, 180n, 240n, 300n, 360n, 420n, 480n, 600n])
      // The log scanned is the account's own, from a recorded block, and never from zero.
      expect(scan.handle).toMatchObject({ chainId: 63, address: ACCOUNT })
      expect(scan.fn.mock.calls[0][0]).toMatchObject({ fromBlock: 100, chainId: 63 })
      // The position is read by number, then at the place the market says it holds, at the same block.
      const byNumber = reads.fn.mock.calls.filter(([, c]) => c.functionName === 'getPositions' && c.args[1] === 1n)
      expect(byNumber.map(([, c]) => [c.args[0], c.blockNumber])).toEqual([[600n, 700n]])
    })

    it('does not list a logged position another account now holds', async () => {
      scan.fn = vi.fn(async () => ({ logs: [{ args: { id: 601n } }], complete: true, scannedTo: 700 }))
      reads.fn = market(900n)
      expect((await readPositions(63, ACCOUNT)).value.rows.some((v) => v.id === 601n)).toBe(false)
    })

    it('stays partial when the log stops short of the block the positions were read at', async () => {
      scan.fn = vi.fn(async () => ({ logs: [{ args: { id: 600n } }], complete: true, scannedTo: 699 }))
      reads.fn = market(900n)
      expect((await readPositions(63, ACCOUNT)).value.partial).toBe(true)
    })

    it('stays partial when the log read fails, and when no starting block is recorded', async () => {
      reads.fn = market(900n)
      scan.fn = vi.fn(async () => { throw new Error('logs refused') })
      expect((await readPositions(63, ACCOUNT)).value.partial).toBe(true)
      blocks.current = {}
      scan.fn = vi.fn()
      expect((await readPositions(63, ACCOUNT)).value.partial).toBe(true)
      expect(scan.fn).not.toHaveBeenCalled()
    })

    it('is unreadable when the market contradicts itself at one block', async () => {
      scan.fn = vi.fn(async () => ({ logs: [{ args: { id: 600n } }], complete: true, scannedTo: 700 }))
      reads.fn = market(900n, { 600n: view(600n, ACCOUNT, 601n) })
      expect((await readPositions(63, ACCOUNT)).status).toBe('unreadable')
    })
  })

  it('is unreadable rather than empty when a page fails', async () => {
    reads.fn = async () => { throw new Error('down') }
    expect((await readPositions(63, ACCOUNT)).status).toBe('unreadable')
  })

  it('is unreadable when the block to read at is unknown', async () => {
    getBlockNumber.mockRejectedValue(new Error('no head'))
    reads.fn = market(10n)
    expect(await readPositions(63, ACCOUNT)).toMatchObject({ status: 'unreadable', reason: 'no head' })
  })
})

describe('lookupPosition', () => {
  const position = (owner, listIndex) => ({ owner, listIndex })
  const chain = (byId) => async (_c, { functionName, args }) => {
    if (functionName === 'getPosition') {
      const found = byId[args[0]]
      if (!found) throw { data: encodeErrorResult({ abi: HASH_PERP_ABI, errorName: 'UnknownPosition', args: [args[0]] }) }
      return found
    }
    return [{ id: 812n, position: byId[812n] }]
  }

  it('finds the account’s own position by number', async () => {
    reads.fn = chain({ 812n: position(ACCOUNT, 40n) })
    const r = await lookupPosition(63, ACCOUNT, 812n)
    expect(r.value.row.id).toBe(812n)
  })

  it('answers null — not a failure — for a number nobody holds or another account holds', async () => {
    reads.fn = chain({ 812n: position(OWNER, 40n) })
    expect((await lookupPosition(63, ACCOUNT, 812n)).value.row).toBe(null)
    expect((await lookupPosition(63, ACCOUNT, 5n)).value.row).toBe(null)
  })

  it('is unreadable when the read fails', async () => {
    reads.fn = async () => { throw new Error('down') }
    expect((await lookupPosition(63, ACCOUNT, 812n)).status).toBe('unreadable')
  })
})

describe('readOpenFeeQuote', () => {
  const ROUTER = '0x00000000000000000000000000000000000000f1'
  const TREASURY = '0x00000000000000000000000000000000000000f2'
  const ZERO = '0x0000000000000000000000000000000000000000'
  const chain = (treasury = TREASURY) => vi.fn(async (_c, { functionName }) => ({ feeRouter: ROUTER, treasury })[functionName])

  it('quotes no fee, and reads nothing, where there is no factory to open through', async () => {
    addresses.current = { hashPerp: MARKET_ADDRESS }
    reads.fn = vi.fn()
    feeQuote.fn = vi.fn()
    expect(await readOpenFeeQuote(63)).toMatchObject({ available: false, bps: 0 })
    expect(reads.fn).not.toHaveBeenCalled()
    expect(feeQuote.fn).not.toHaveBeenCalled()
  })

  it('asks the router the FACTORY holds, not the configured one', async () => {
    addresses.current.feeRouter = '0x00000000000000000000000000000000000000aa'
    reads.fn = chain()
    feeQuote.fn = vi.fn(async () => ({ available: true, bps: 40, capBps: 250, routerAddress: ROUTER }))
    const quote = await readOpenFeeQuote(63)
    expect(feeQuote.fn.mock.calls[0][0]).toMatchObject({ chainId: 63, routerAddress: ROUTER, serviceId: '0xopen' })
    expect(reads.fn.mock.calls[0][1]).toMatchObject({ address: FACTORY, functionName: 'feeRouter' })
    expect(quote).toMatchObject({ available: true, bps: 40, treasury: TREASURY })
  })

  it('quotes no fee when no treasury is set, because the account takes none', async () => {
    reads.fn = chain(ZERO)
    feeQuote.fn = async () => ({ available: true, bps: 40, capBps: 250, routerAddress: ROUTER })
    expect(await readOpenFeeQuote(63)).toMatchObject({ bps: 0, waivedNoTreasury: true })
  })

  it('is failed, never zero, when the factory, the router or the treasury cannot be read', async () => {
    feeQuote.fn = async () => ({ available: true, bps: 40, capBps: 250, routerAddress: ROUTER })
    reads.fn = async () => { throw new Error('rpc down') }
    expect(await readOpenFeeQuote(63)).toEqual({ failed: true, available: false, bps: 0 })
    reads.fn = chain()
    feeQuote.fn = async () => { throw new Error('router unreadable') }
    expect(await readOpenFeeQuote(63)).toEqual({ failed: true, available: false, bps: 0 })
    feeQuote.fn = async () => ({ available: true, bps: 40, capBps: 250, routerAddress: ROUTER })
    reads.fn = vi.fn(async (_c, { functionName }) => {
      if (functionName === 'treasury') throw new Error('rpc down')
      return ROUTER
    })
    expect(await readOpenFeeQuote(63)).toEqual({ failed: true, available: false, bps: 0 })
  })
})
