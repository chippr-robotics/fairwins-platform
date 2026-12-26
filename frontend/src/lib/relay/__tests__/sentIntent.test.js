/**
 * B-054: what is known about a posted intent. The rule under test throughout: a used nonce is not
 * "done", an unreadable chain is not a verdict, and one account's request is never another's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ chain: {}, logs: [], reads: [], queries: [] }))
vi.mock('../../chains/publicClient', () => ({
  getLogScanClient: (chainId) => h.scan ?? { client: null, maxRange: 5000, chainId },
  getPublicClient: () => ({
    getBlock: async () => {
      if (h.chain.fail) throw new Error('rpc down')
      return { number: h.chain.number, timestamp: h.chain.timestamp }
    },
    getLogs: async (query) => {
      h.queries.push(query)
      if (h.chain.logsFail) throw new Error('range too wide')
      return h.logs.filter((log) => log.event === query.event.name && log.block >= query.fromBlock && log.block <= query.toBlock)
    },
  }),
}))
vi.mock('../../chains/readContract', () => ({
  readContract: vi.fn(async (_chainId, read) => {
    h.reads.push(read)
    return h.chain.used
  }),
}))

import {
  claimSend,
  describeRequest,
  detailsOf,
  findOut,
  listOpen,
  markInFlight,
  subscribeUnsettled,
  unsettledVersion,
  forgetUnsettled,
  listUnsettled,
  readState,
  rememberUnsettled,
  sameRequest,
  EXPIRY_MARGIN_S,
  canDismiss,
  markUsed,
} from '../sentIntent'

const ME = '0x' + 'a1'.repeat(20)
const OTHER = '0x' + 'c3'.repeat(20)
const REGISTRY = '0x' + 'aa'.repeat(20)
const marker = (n) => '0x' + n.repeat(32)
const nowS = () => Math.floor(Date.now() / 1000)

const intent = (over = {}) => ({
  chainId: 137,
  action: 'declareWinner',
  targetContract: REGISTRY,
  params: { wagerId: '5', winner: OTHER, actor: ME },
  signature: '0x1234',
  validBefore: nowS() + 3600,
  uniquenessMarker: marker('aa'),
  ...over,
})
const own = { chainId: 137, action: 'declareWinner', subject: '5', signer: ME }

beforeEach(() => {
  window.localStorage.clear()
  h.scan = null
  h.chain = { used: false, number: 100_000n, timestamp: BigInt(nowS()) }
  h.logs = []
  h.reads = []
  h.queries = []
})
afterEach(() => {
  vi.restoreAllMocks()
  // A failed write leaves the records in memory; a good one puts storage back in charge.
  rememberUnsettled(intent({ uniquenessMarker: marker('ee') }))
  forgetUnsettled(intent({ uniquenessMarker: marker('ee') }))
})

describe('readState', () => {
  it('reads the nonce at the block it judged expiry by', async () => {
    await readState(intent())
    expect(h.reads[0]).toMatchObject({ functionName: 'authorizationState', args: [ME, marker('aa')], blockNumber: 100_000n })
  })

  it.each([
    ['IntentNonceUsed', 'executed'],
    ['NonceInvalidated', 'cancelled'],
  ])('a used nonce with %s is %s, searched by signer and nonce in bounded windows', async (event, state) => {
    h.chain.used = true
    h.logs = [{ event, block: 92_000n, transactionHash: '0xfeed' }]
    await expect(readState(intent(), { recordedAt: Date.now() - 20_000_000 })).resolves.toEqual({ state, txHash: '0xfeed' })
    for (const q of h.queries) {
      expect(q.args).toEqual({ signer: ME, nonce: marker('aa') })
      expect(q.address).toBe(REGISTRY)
      expect(q.toBlock - q.fromBlock).toBeLessThan(5000n)
      expect(q.fromBlock).toBeGreaterThanOrEqual(60_000n)
    }
  })

  it.each([
    ['no event in range', {}],
    ['the logs cannot be read', { logsFail: true }],
  ])('used with %s is "used", never executed', async (_name, chain) => {
    Object.assign(h.chain, chain, { used: true })
    await expect(readState(intent())).resolves.toEqual({ state: 'used' })
  })

  it.each([
    ['AuthorizationUsed', 'executed'],
    ['AuthorizationCanceled', 'cancelled'],
  ])('a pool join reads the token’s %s', async (event, state) => {
    h.chain.used = true
    h.logs = [{ event, block: 99_999n, transactionHash: '0xfeed' }]
    const join = intent({ action: 'poolJoin', params: { pool: REGISTRY }, signature: undefined, authorization: { from: ME, value: '1', r: '0x1' } })
    await expect(readState(join)).resolves.toEqual({ state, txHash: '0xfeed' })
    expect(h.queries[0].args).toEqual({ authorizer: ME, nonce: marker('aa') })
    expect(h.queries[0].address).not.toBe(REGISTRY)
  })

  it('reads history from the chain’s log endpoint, in the width it takes', async () => {
    const getLogs = vi.fn(async (q) => (q.event.name === 'IntentNonceUsed' ? [{ transactionHash: '0xhist' }] : []))
    h.scan = { client: { getLogs }, maxRange: 1000 }
    h.chain.used = true
    await expect(readState(intent())).resolves.toEqual({ state: 'executed', txHash: '0xhist' })
    expect(getLogs.mock.calls[0][0].toBlock - getLogs.mock.calls[0][0].fromBlock).toBe(999n)
    expect(h.queries).toHaveLength(0)
  })

  it('is dead only past validBefore by the reorg margin', async () => {
    const i = intent()
    h.chain.timestamp = BigInt(i.validBefore + EXPIRY_MARGIN_S)
    await expect(readState(i)).resolves.toEqual({ state: 'unused' })
    h.chain.timestamp += 1n
    await expect(readState(i)).resolves.toEqual({ state: 'dead' })
  })

  it('an unreadable chain is no verdict', async () => {
    h.chain.fail = true
    await expect(readState(intent())).resolves.toEqual({ state: null })
  })
})

describe('findOut', () => {
  const gateway = (held) => ({ lookupIntent: vi.fn(async () => held) })

  it('the chain outranks the gateway', async () => {
    h.chain.used = true
    h.logs = [{ event: 'NonceInvalidated', block: 100_000n, transactionHash: '0xc' }]
    await expect(findOut(intent(), gateway({ state: 'accepted', intentId: 'x' }))).resolves.toEqual({ kind: 'cancelled', txHash: '0xc' })
  })

  it.each([
    [{ state: 'accepted', intentId: 'x' }, 'accepted'],
    [{ state: 'not_submitted' }, 'not-sent'],
    [{ state: 'unknown' }, 'pending'],
    [null, 'pending'],
  ])('unused and %j is %s', async (held, kind) => {
    await expect(findOut(intent(), gateway(held))).resolves.toMatchObject({ kind })
  })
})

describe('the records', () => {
  it('are one signer’s: not another’s, and none at all for an unnamed signer', () => {
    rememberUnsettled(intent())
    expect(listUnsettled(own)).toHaveLength(1)
    expect(listUnsettled({ ...own, signer: OTHER })).toHaveLength(0)
    expect(listUnsettled({ ...own, signer: null })).toHaveLength(0)
  })

  it.each([
    ['not JSON', '{'],
    ['not a list', '{"a":1}'],
    ['a null entry', '[null]'],
    ['no intent', `[{"at":${Date.now()}}]`],
    ['an unknown action', `[{"at":${Date.now()},"intent":{"action":"x"}}]`],
    ['no params', JSON.stringify([{ at: Date.now(), intent: intent({ params: null }) }])],
    ['a bad contract', JSON.stringify([{ at: Date.now(), intent: intent({ targetContract: 'nope' }) }])],
    ['a bad nonce', JSON.stringify([{ at: Date.now(), intent: intent({ uniquenessMarker: 5 }) }])],
  ])('a stored record that is %s is ignored and blocks nothing', (_name, raw) => {
    window.localStorage.setItem('fw_relay_unsettled_v1', raw)
    expect(listUnsettled(own)).toEqual([])
    rememberUnsettled(intent())
    expect(listUnsettled(own)).toHaveLength(1)
  })

  it('are kept in memory when storage will not take them', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    rememberUnsettled(intent())
    expect(listUnsettled(own)).toHaveLength(1)
    forgetUnsettled(intent())
  })

  it('drop the signatures of an expired request', () => {
    rememberUnsettled(intent({ validBefore: nowS() - 4000, authorization: { from: ME, value: '1', v: 27, r: '0x1', s: '0x2' } }))
    const [kept] = listUnsettled(own)
    expect(kept.signature).toBeUndefined()
    expect(kept.authorization).toEqual({ from: ME, value: '1' })
  })
})

describe('what the standing notice reads', () => {
  it('is this account’s records that nothing is working on, and it is told when that changes', () => {
    const seen = vi.fn()
    const stop = subscribeUnsettled(seen)
    const before = unsettledVersion()
    rememberUnsettled(intent())
    expect(listOpen([OTHER, ME.toUpperCase().replace('0X', '0x')])).toHaveLength(1)
    expect(listOpen([OTHER, null])).toHaveLength(0)
    markInFlight(intent())
    expect(listOpen([ME])).toHaveLength(0)
    const told = seen.mock.calls.length
    markInFlight(intent(), false) // the action let go of it: the notice has to hear
    expect(seen.mock.calls.length).toBeGreaterThan(told)
    expect(listOpen([ME])).toHaveLength(1)
    expect(unsettledVersion()).toBeGreaterThan(before)
    expect(seen).toHaveBeenCalled()
    stop()
  })
})

describe('sameRequest', () => {
  const signed = () =>
    intent({
      action: 'declareWinner',
      params: { wagerId: '7', winner: OTHER, actor: ME, nonce: '0x1', validAfter: 0, validBefore: 5 },
    })
  const wanted = (over = {}) => ({ params: { wagerId: 7, winner: OTHER.toUpperCase().replace('0X', '0x') }, targetContract: signed().targetContract, ...over })

  it('matches on every parameter, however it is typed, ignoring what signing adds', () => {
    expect(sameRequest(signed(), wanted())).toBe(true)
  })
  it.each([
    ['another winner', { params: { wagerId: 7, winner: ME } }],
    ['an extra parameter', { params: { wagerId: 7, winner: OTHER, note: 'x' } }],
    ['another contract', { targetContract: ME }],
    ['a payment', { value: 5n }],
  ])('does not match %s', (_name, over) => {
    expect(sameRequest(signed(), wanted(over))).toBe(false)
  })
})

describe('describeRequest', () => {
  it('says what it was: winner, amount, recipient', () => {
    expect(describeRequest(intent())).toBe('declare 0xc3c3…c3c3 the winner of wager 5')
    const pool = { pool: REGISTRY, entries: [{ winner: OTHER, amount: '2500000' }] }
    expect(describeRequest(intent({ action: 'poolProposeOutcome', params: pool }))).toBe(
      'propose a payout to 0xc3c3…c3c3 from pool 0xaaaa…aaaa'
    )
    expect(describeRequest(intent({ action: 'acceptWager', params: { wagerId: 9 }, authorization: { value: '3000000' } }))).toBe(
      'accept wager 9, paying 3 USDC'
    )
  })
})

describe('detailsOf', () => {
  it('gives the dialog winner, amount, opponent and recipient in full', () => {
    expect(detailsOf(intent())).toEqual({ amount: null, winner: OTHER, opponent: null, recipient: null })
    expect(detailsOf(intent({ action: 'createWager', params: { opponent: OTHER }, authorization: { value: '5000000' } }))).toMatchObject({
      amount: '5 USDC',
      opponent: OTHER,
    })
    const pool = { entries: [{ winner: OTHER, amount: '2500000' }, { winner: ME, amount: '1000000' }] }
    // The pool's token is not in the request: no amount rather than one with guessed decimals.
    expect(detailsOf(intent({ params: pool }))).toMatchObject({ winner: `${OTHER}, ${ME}`, amount: null })
  })

  it('shows an amount only in a token it knows, in that token’s decimals', async () => {
    const { NETWORKS } = await import('../../../config/networks')
    const create = (token) => intent({ action: 'poolCreate', params: { token, buyIn: '2500000' } })
    expect(describeRequest(create(NETWORKS[137].stablecoin.address))).toBe('create a pool with a buy-in of 2.5 USDC')
    expect(describeRequest(create(OTHER))).toBe('create a pool')
    const decimals = NETWORKS[137].stablecoin.decimals
    NETWORKS[137].stablecoin.decimals = 18
    expect(describeRequest(create(NETWORKS[137].stablecoin.address))).toContain('0.0000000000025 USDC')
    NETWORKS[137].stablecoin.decimals = decimals
  })
})

describe('claimSend', () => {
  it('lets one holder at a time, and again after release', async () => {
    const release = await claimSend('k')
    await expect(claimSend('k')).resolves.toBeNull()
    release()
    ;(await claimSend('k'))()
  })

  it('refuses while another tab holds the Web Lock', async () => {
    vi.stubGlobal('navigator', { ...navigator, locks: { request: async (_n, _o, run) => run(null) } })
    await expect(claimSend('other-tab')).resolves.toBeNull()
    vi.unstubAllGlobals()
    ;(await claimSend('other-tab'))()
  })
})

describe('an expired record keeps no signature, wherever it was', () => {
  it('drops the claim-code proof carried in the parameters', () => {
    const open = intent({
      action: 'acceptOpenWager',
      params: { wagerId: '5', taker: ME, claimCodeSig: '0xbeef' },
      validBefore: nowS() - 4000,
    })
    rememberUnsettled(open)
    const [held] = listUnsettled({ chainId: 137, action: 'acceptOpenWager', subject: '5', signer: ME })
    expect(held.params).toEqual({ wagerId: '5', taker: ME })
    expect(JSON.stringify(held)).not.toContain('beef')
    // Saved again by any other write: gone from storage too.
    rememberUnsettled(intent({ uniquenessMarker: marker('bb') }))
    expect(window.localStorage.getItem('fw_relay_unsettled_v1')).not.toContain('beef')
    forgetUnsettled(open)
  })

  it('and the proof is not part of what is being asked', () => {
    const open = intent({ action: 'acceptOpenWager', params: { wagerId: '5', taker: ME, claimCodeSig: '0xbeef' } })
    expect(sameRequest(open, { params: { wagerId: '5', claimCodeSig: '0xcafe' } })).toBe(true)
  })
})

describe('a record the chain shows used but cannot explain', () => {
  it('is kept, and may be dismissed; so may one past its time limit', () => {
    const live = intent()
    rememberUnsettled(live)
    expect(canDismiss(live)).toBe(false)
    markUsed(live)
    expect(canDismiss(live)).toBe(true)
    expect(listUnsettled(own)).toHaveLength(1)
    const late = intent({ uniquenessMarker: marker('bb'), validBefore: nowS() - EXPIRY_MARGIN_S - 1 })
    rememberUnsettled(late)
    expect(canDismiss(late)).toBe(true)
  })
})

describe('a request the relayer gave up on', () => {
  it.each(['failed', 'rejected'])('(%s) is not "accepted": it can still be sent or cancelled', async (status) => {
    const relayer = { lookupIntent: async () => ({ state: 'accepted', intentId: 'in_1', status }) }
    await expect(findOut(intent(), relayer)).resolves.toEqual({ kind: 'pending', failed: true })
  })
})
