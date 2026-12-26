/**
 * B-054: what is known about a posted intent. The rule under test throughout: a used nonce is not
 * "done", an unreadable chain is not a verdict, and one account's request is never another's.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ chain: {}, logs: [], reads: [], queries: [] }))
vi.mock('../../chains/publicClient', () => ({
  getLogScanClient: (chainId) => h.scan ?? { client: null, maxRange: 5000, chainId },
  getPublicClient: () => ({
    getBlock: async (which) => {
      if (h.chain.fail) throw new Error('rpc down')
      const number = which?.blockNumber ?? h.chain.number
      // Unless a test says otherwise, one block a second.
      const tsOf = h.chain.tsOf ?? ((n) => h.chain.timestamp - (h.chain.number - n))
      return { number, timestamp: tsOf(number) }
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
  chainTime,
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
    await expect(readState(intent(), { recordedAt: Date.now() - 5_000_000 })).resolves.toEqual({ state: 'executed', txHash: '0xhist' })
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

  it('drop the signatures of an expired request', async () => {
    rememberUnsettled(intent({ validBefore: nowS() - 4000, authorization: { from: ME, value: '1', v: 27, r: '0x1', s: '0x2' } }))
    await chainTime(137)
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
  it('drops the claim-code proof carried in the parameters', async () => {
    const open = intent({
      action: 'acceptOpenWager',
      params: { wagerId: '5', taker: ME, claimCodeSig: '0xbeef' },
      validBefore: nowS() - 4000,
    })
    rememberUnsettled(open)
    await chainTime(137)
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

describe('what is kept does not depend on this device’s clock', () => {
  const DAY = 86_400
  const signed = (over) => intent({ authorization: { from: ME, value: '1', v: 27, r: '0x1', s: '0x2' }, ...over })
  const jump = (seconds) => vi.spyOn(Date, 'now').mockReturnValue((nowS() + seconds) * 1000)
  const stored = () => JSON.parse(window.localStorage.getItem('fw_relay_unsettled_v1') ?? '[]')

  it.each([3 * 3600, 8 * DAY])('a jump of %i s loses neither the record nor its signature', async (seconds) => {
    rememberUnsettled(signed())
    jump(seconds)
    expect(listUnsettled(own)[0].signature).toBe('0x1234')
    await chainTime(137) // the chain says no time has passed
    expect(listUnsettled(own)[0]).toMatchObject({ signature: '0x1234', authorization: { r: '0x1' } })
  })

  it('keeps everything while the chain cannot be read', async () => {
    rememberUnsettled(signed({ validBefore: nowS() - 30 * DAY }))
    jump(30 * DAY)
    h.chain.fail = true
    await chainTime(137)
    expect(listUnsettled(own)[0].signature).toBe('0x1234')
  })

  it('drops a record a week past its limit by the chain’s time, and only on that chain', async () => {
    rememberUnsettled(signed({ validBefore: nowS() - 8 * DAY }))
    rememberUnsettled(signed({ chainId: 10, uniquenessMarker: marker('bb'), validBefore: nowS() - 8 * DAY }))
    await chainTime(137)
    expect(stored().map((r) => r.intent.chainId)).toEqual([10])
  })

  it('a read of the nonce tidies as well', async () => {
    rememberUnsettled(signed({ validBefore: nowS() - 4000 }))
    await readState(intent({ uniquenessMarker: marker('bb') }))
    expect(listUnsettled(own)[0].signature).toBeUndefined()
  })

  const many = (count, validBefore) => {
    for (let n = 0; n < count; n += 1) {
      rememberUnsettled(intent({ uniquenessMarker: '0x' + n.toString(16).padStart(64, '0'), validBefore }))
    }
  }

  it('is bounded by dropping what the chain shows is over, oldest first', async () => {
    many(50, nowS() - 600)
    await chainTime(137)
    expect(stored()).toHaveLength(50)
    rememberUnsettled(intent())
    expect(stored()).toHaveLength(50)
    expect(stored().at(-1).intent.uniquenessMarker).toBe(marker('aa'))
    expect(stored()[0].intent.uniquenessMarker.endsWith('01')).toBe(true)
  })

  it('never by dropping a request that may still be valid', async () => {
    many(60, nowS() + 3600)
    jump(30 * DAY)
    await chainTime(137)
    expect(stored()).toHaveLength(60)
  })

  it('asks the chain about the old ones when it is over the bound', async () => {
    many(50, nowS() - 600)
    expect(stored()).toHaveLength(50)
    rememberUnsettled(intent())
    await vi.waitFor(() => expect(stored()).toHaveLength(50))
  })
})

describe('a record the chain shows used but cannot explain', () => {
  it('is kept, and may be dismissed', () => {
    const live = intent()
    rememberUnsettled(live)
    expect(canDismiss(live, nowS())).toBe(false)
    markUsed(live)
    expect(canDismiss(live)).toBe(true)
    expect(listUnsettled(own)).toHaveLength(1)
  })

  it('dismissal for age goes by the chain’s block time, never this device’s clock', () => {
    const late = intent({ uniquenessMarker: marker('bb') })
    rememberUnsettled(late)
    vi.spyOn(Date, 'now').mockReturnValue((late.validBefore + 86_400) * 1000)
    expect(canDismiss(late)).toBe(false) // block time unread
    expect(canDismiss(late, late.validBefore + EXPIRY_MARGIN_S)).toBe(false)
    expect(canDismiss(late, late.validBefore + EXPIRY_MARGIN_S + 1)).toBe(true)
  })
})

describe('finding the event on a chain with fast or slow blocks', () => {
  /** `perBlock` seconds a block; the head is 100_000 blocks past a round base. */
  const chainAt = (perBlock, head = 10_000_000n) => {
    const headTs = nowS()
    const tsOf = (n) => BigInt(Math.floor(headTs - Number(head - n) * perBlock))
    h.chain = { used: true, number: head, timestamp: BigInt(headTs), tsOf }
    return head
  }

  it.each([
    ['0.25 s (Arbitrum), an hour and a half later', 0.25, 5400],
    ['0.25 s, three days later', 0.25, 3 * 86400],
    ['2 s, three days later', 2, 3 * 86400],
    ['12 s, three days later', 12, 3 * 86400],
  ])('%s', async (_name, perBlock, ago) => {
    const head = chainAt(perBlock)
    const sentAt = nowS() - ago
    // Carried out 20 s after it was signed.
    h.logs = [{ event: 'IntentNonceUsed', block: head - BigInt(Math.floor((ago - 20) / perBlock)), transactionHash: '0xfeed' }]
    const i = intent({ validBefore: sentAt + 3600 })
    await expect(readState(i, { recordedAt: sentAt * 1000 })).resolves.toEqual({ state: 'executed', txHash: '0xfeed' })
    // Bounded: forward from the signing, not back through the whole age.
    expect(h.queries.length).toBeLessThanOrEqual(4)
  })

  it('without a record time, starts from what the signature says', async () => {
    const head = chainAt(0.25)
    h.logs = [{ event: 'NonceInvalidated', block: head - 20_000n, transactionHash: '0xfeed' }]
    const i = intent({ validBefore: nowS() - 5000 + 3600 })
    await expect(readState(i)).resolves.toEqual({ state: 'cancelled', txHash: '0xfeed' })
  })

  it('widens the search when the recent blocks were slower than the older ones', async () => {
    const head = chainAt(0.25)
    const headTs = Number(h.chain.timestamp)
    // 2 s a block for the last 10 000, 0.25 s before: the first estimate falls far short.
    const tsOf = (n) => {
      const back = Number(head - n)
      return BigInt(Math.floor(headTs - Math.min(back, 10_000) * 2 - Math.max(back - 10_000, 0) * 0.25))
    }
    h.chain.tsOf = tsOf
    const sentAt = headTs - 3 * 86400
    const block = head - BigInt(10_000 + (3 * 86400 - 20 - 20_000) * 4)
    h.logs = [{ event: 'IntentNonceUsed', block, transactionHash: '0xfeed' }]
    await expect(readState(intent({ validBefore: sentAt + 3600 }), { recordedAt: sentAt * 1000 })).resolves.toEqual({
      state: 'executed',
      txHash: '0xfeed',
    })
  })

  it('stops after a bounded number of windows', async () => {
    chainAt(0.25)
    await expect(readState(intent(), { recordedAt: Date.now() - 6 * 86400 * 1000 })).resolves.toEqual({ state: 'used' })
    expect(h.queries.length).toBeGreaterThan(0)
    expect(h.queries.length).toBeLessThanOrEqual(60)
  })
})

describe('a request the relayer gave up on', () => {
  it.each(['failed', 'rejected'])('(%s) is not "accepted": it can still be sent or cancelled', async (status) => {
    const relayer = { lookupIntent: async () => ({ state: 'accepted', intentId: 'in_1', status }) }
    await expect(findOut(intent(), relayer)).resolves.toEqual({ kind: 'pending', failed: true })
  })
})
