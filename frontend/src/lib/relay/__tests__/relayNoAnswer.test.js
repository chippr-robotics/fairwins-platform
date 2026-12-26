/**
 * B-054: a posted intent with no answer. The counting self-submit is the point of every case — a
 * second, separately built transaction is what makes an action happen twice.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { decodeFunctionData, parseAbi } from 'viem'
import { RelayOutcomeUnknown, RelayerUnavailable } from '../errors'

const h = vi.hoisted(() => ({
  makeRelayer: vi.fn(),
  // `how`: which event the chain holds for a used nonce (null: none readable).
  chain: { used: false, timestamp: 1000n, fail: false, how: 'IntentNonceUsed' },
}))
vi.mock('../intentClient', () => ({ makeRelayer: h.makeRelayer }))
vi.mock('../../chains/publicClient', () => ({
  getLogScanClient: () => ({ client: null, maxRange: 5000 }),
  getPublicClient: () => ({
    getBlock: async () => {
      if (h.chain.fail) throw new Error('rpc down')
      return { number: 5n, timestamp: h.chain.timestamp }
    },
    getLogs: async ({ event }) => (event.name === h.chain.how ? [{ transactionHash: '0xchain' }] : []),
  }),
}))
vi.mock('../../chains/readContract', () => ({ readContract: vi.fn(async () => h.chain.used) }))

import { useIntentAction, INTENT_STATUS, EARLIER_REQUEST_DONE_MESSAGE, DONE_OR_CANCELLED_MESSAGE, NOT_SENT_MESSAGE } from '../useIntentAction'
import { setRelayDecisionHost } from '../relayDecision'
import { claimSend, forgetUnsettled, listUnsettled, rememberUnsettled, subjectOf } from '../sentIntent'
import { OUTCOME_UNRESOLVED } from '../../chains/receiptOutcome'

const ME = '0x00000000000000000000000000000000000000bb'
const REGISTRY = '0x00000000000000000000000000000000000000aa'
const marker = (n) => '0x' + n.repeat(32)
const NOW = Math.floor(Date.now() / 1000)
const VALID = NOW + 3600
/** A block time safely past expiry. */
const LATER = BigInt(VALID + 121)

const claim = (over = {}) => ({
  intentClass: 'signer-attributed',
  chainId: 137,
  action: 'claimPayout',
  targetContract: REGISTRY,
  params: { wagerId: '7', claimant: ME },
  signature: '0x1234',
  validAfter: 0,
  validBefore: VALID,
  uniquenessMarker: marker('aa'),
  ...over,
})

const noAnswer = () => Promise.reject(new RelayOutcomeUnknown('no answer', { code: 'timeout' }))

function relayer({ relayIntent = vi.fn(noAnswer), lookupIntent = vi.fn(async () => null), pollStatus = vi.fn() } = {}) {
  const handle = { probeHealth: vi.fn(async () => true), relayIntent, lookupIntent, pollStatus }
  h.makeRelayer.mockReturnValue(handle)
  return handle
}

function setup(over = {}) {
  const selfSubmit = vi.fn(async () => ({ hash: '0xself' }))
  const sendTransaction = vi.fn(async () => ({ hash: '0xmine' }))
  const buildIntent = vi.fn(async () => claim())
  const props = {
    action: 'claimPayout',
    chainId: 137,
    buildIntent,
    selfSubmit,
    sendTransaction,
    subjectFor: (wagerId) => subjectOf(wagerId === undefined ? {} : { wagerId }),
    settleRounds: 2,
    settleIntervalMs: 0,
    getAccount: async () => ME,
    pollIntervalMs: 0,
    maxPollMs: 50,
    ...over,
  }
  const view = renderHook(() => useIntentAction(props))
  const run = async (...args) => {
    let out
    await act(async () => {
      out = await view.result.current.run(...args)
    })
    return out
  }
  return { ...props, props, view, run }
}

/** Answer the member's question from a script; records what was offered. */
function member(...choices) {
  const asked = []
  setRelayDecisionHost(async (request) => {
    asked.push(request)
    return choices[asked.length - 1] ?? 'stop'
  })
  return asked
}

beforeEach(() => {
  window.localStorage.clear()
  h.makeRelayer.mockReset()
  h.chain = { used: false, timestamp: BigInt(NOW), fail: false, how: 'IntentNonceUsed' }
  setRelayDecisionHost(null)
})

describe('a posted intent with no answer', () => {
  it('is NOT self-submitted, and says neither failed nor nothing happened', async () => {
    relayer()
    const t = setup()
    const out = await t.run('7')
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(t.sendTransaction).not.toHaveBeenCalled()
    expect(out.error.code).toBe(OUTCOME_UNRESOLVED)
    expect(out.error.message).toMatch(/could not confirm your request/)
    expect(out.error.resumable).toBe(true)
    expect(out.error.message).not.toMatch(/failed|nothing happened/i)
    expect(t.view.result.current.status).toBe(INTENT_STATUS.PENDING)
  })

  it('self-submits when the gateway says it never submitted it', async () => {
    relayer({ lookupIntent: vi.fn(async () => ({ state: 'not_submitted' })) })
    const t = setup()
    const out = await t.run('7')
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
    expect(out.reason).toBe('relay-not-submitted')
  })

  it('self-submits once the intent can no longer execute', async () => {
    h.chain.timestamp = LATER
    relayer()
    const t = setup()
    await t.run('7')
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
  })

  it('does not treat an unreadable chain as unused or expired', async () => {
    h.chain = { used: false, timestamp: LATER, fail: true, how: null }
    relayer()
    const t = setup()
    const out = await t.run('7')
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(out.error.code).toBe(OUTCOME_UNRESOLVED)
  })

  it('reports done when the chain shows the nonce used', async () => {
    h.chain.used = true
    relayer({ lookupIntent: vi.fn(async () => ({ state: 'unknown' })) })
    const t = setup()
    const out = await t.run('7')
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(out.error).toBeUndefined()
    expect(t.view.result.current.status).toBe(INTENT_STATUS.CONFIRMED)
  })

  it('follows it when the gateway says it accepted it', async () => {
    const pollStatus = vi.fn(async () => ({ status: 'confirmed', txHash: '0xrelay' }))
    relayer({ lookupIntent: vi.fn(async () => ({ state: 'accepted', intentId: 'in_1' })), pollStatus })
    const t = setup()
    const out = await t.run('7')
    expect(pollStatus).toHaveBeenCalledWith('in_1')
    expect(out).toMatchObject({ via: 'relay', txHash: '0xrelay' })
    expect(t.selfSubmit).not.toHaveBeenCalled()
  })

  it('asks the gateway again while it is still working', async () => {
    const lookupIntent = vi.fn().mockResolvedValueOnce({ state: 'in_progress' }).mockResolvedValue({ state: 'not_submitted' })
    relayer({ lookupIntent })
    const t = setup()
    await t.run('7')
    expect(lookupIntent).toHaveBeenCalledTimes(2)
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
  })
})

/** "Check again" asks. It never signs and never sends, whatever it finds. */
describe('a check that finds the request definitely not taken', () => {
  /** Unknown through the automatic rounds; definitely not taken once the member has been asked. */
  const thenNotTaken = (how) => {
    const world = { asked: false }
    const lookupIntent = vi.fn(async () => (world.asked && how === 'gateway' ? { state: 'not_submitted' } : { state: 'unknown' }))
    relayer({ lookupIntent })
    const asks = []
    setRelayDecisionHost(async (request) => {
      asks.push(request)
      world.asked = true
      if (how === 'expired') h.chain.timestamp = LATER
      return 'check'
    })
    return asks
  }
  const unsettled = () => listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })

  it.each(['gateway', 'expired'])('(%s) in the same press: cleared, said plainly, nothing signed or sent', async (how) => {
    const asks = thenNotTaken(how)
    const t = setup()
    const out = await t.run('7')
    expect(asks).toHaveLength(1)
    expect(out.error.message).toBe(NOT_SENT_MESSAGE)
    expect(out.error.notSent).toBe(true)
    expect(out.error.code).toBeUndefined()
    expect(t.view.result.current.status).toBe(INTENT_STATUS.FAILED)
    expect(t.buildIntent).toHaveBeenCalledTimes(1)
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(t.sendTransaction).not.toHaveBeenCalled()
    expect(unsettled()).toEqual([])
  })

  it('about the same request, from a later press: the same, and the next press starts afresh', async () => {
    relayer()
    const t = setup({ wantedFor: () => ({ params: { wagerId: '7' }, targetContract: claim().targetContract }) })
    await t.run('7')
    t.buildIntent.mockClear()
    thenNotTaken('gateway')
    const out = await t.run('7')
    expect(out.error.message).toBe(NOT_SENT_MESSAGE)
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(unsettled()).toEqual([])
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_2', status: 'confirmed', txHash: '0x2' })) })
    await t.run('7')
    expect(t.buildIntent).toHaveBeenCalledTimes(1)
  })

  it('after a send of their own failed: nothing further is sent either', async () => {
    relayer()
    setRelayDecisionHost(async () => 'send')
    const sendTransaction = vi.fn(async () => {
      h.chain.timestamp = LATER
      throw new Error('boom')
    })
    const t = setup({ sendTransaction })
    const out = await t.run('7')
    expect(out.error.message).toBe(NOT_SENT_MESSAGE)
    expect(sendTransaction).toHaveBeenCalledTimes(1)
    expect(t.selfSubmit).not.toHaveBeenCalled()
  })
})

describe('what the member can do about it', () => {
  it('send it: the SAME signed request from their wallet, never a fresh action', async () => {
    relayer()
    const asked = member('send')
    const t = setup()
    const out = await t.run('7')
    expect(asked[0]).toMatchObject({ canSend: true, canCancel: true, validBefore: VALID })
    const [tx] = t.sendTransaction.mock.calls[0]
    expect(tx.to).toBe(REGISTRY)
    const { functionName, args } = decodeFunctionData({
      abi: parseAbi(['function claimPayoutWithSig(uint256, address, bytes32, uint256, uint256, bytes)']),
      data: tx.data,
    })
    expect(functionName).toBe('claimPayoutWithSig')
    expect(args[2]).toBe(marker('aa'))
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(out).toMatchObject({ txHash: '0xmine' })
    expect(listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })).toEqual([])
  })

  it('send it, but the relayed copy landed first: done, not failed', async () => {
    relayer()
    member('send')
    const sendTransaction = vi.fn(async () => {
      h.chain.used = true
      throw new Error('execution reverted')
    })
    const t = setup({ sendTransaction })
    const out = await t.run('7')
    expect(out.error).toBeUndefined()
    expect(t.view.result.current.status).toBe(INTENT_STATUS.CONFIRMED)
  })

  it('a wallet refusal is shown and the question asked again', async () => {
    relayer()
    const asked = member('send', 'check', 'stop')
    const t = setup({ sendTransaction: vi.fn(async () => Promise.reject(new Error('user rejected'))) })
    await t.run('7')
    expect(asked[1].problem).toMatch(/declined it in your wallet/)
    expect(asked[2].problem).toBe('We checked again and still cannot tell.')
  })

  it('cancel it: invalidateNonce on the verifying contract', async () => {
    relayer()
    member('cancel')
    const t = setup()
    const out = await t.run('7')
    const [tx] = t.sendTransaction.mock.calls[0]
    expect(tx.to).toBe(REGISTRY)
    expect(decodeFunctionData({ abi: parseAbi(['function invalidateNonce(bytes32)']), data: tx.data }).args[0]).toBe(marker('aa'))
    expect(t.view.result.current.status).toBe(INTENT_STATUS.INVALIDATED)
    expect(out.error.message).toMatch(/cancelled/)
    expect(t.selfSubmit).not.toHaveBeenCalled()
  })

  it('offers no cancel for a pool join, which has no nonce of ours', async () => {
    relayer()
    const asked = member('stop')
    const join = claim({
      action: 'poolJoin',
      params: { pool: REGISTRY },
      authorization: { from: ME, value: '1', validAfter: '0', validBefore: String(VALID), nonce: marker('aa'), v: 27, r: marker('01'), s: marker('02') },
    })
    const t = setup({ action: 'poolJoin', buildIntent: vi.fn(async () => join) })
    await t.run()
    expect(asked[0].canCancel).toBe(false)
  })
})

describe('the next run of the same action', () => {
  const lostThenRetried = async (over, args = ['7']) => {
    relayer()
    const t = setup(over)
    await t.run(...args)
    t.buildIntent.mockClear()
    return t
  }

  it('signs and sends nothing new while the earlier one is unsettled', async () => {
    const t = await lostThenRetried()
    const out = await t.run('7')
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(out.error.code).toBe(OUTCOME_UNRESOLVED)
  })

  it('survives a reload: the record is on the device', async () => {
    rememberUnsettled(claim())
    relayer()
    const asked = member('stop')
    const t = setup()
    await t.run('7')
    expect(asked).toHaveLength(1)
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it('also before a relayer-unset self-submit', async () => {
    const t = await lostThenRetried()
    h.makeRelayer.mockReturnValue(null)
    await t.run('7')
    expect(t.selfSubmit).not.toHaveBeenCalled()
  })

  it('goes ahead normally once the earlier one can never execute', async () => {
    const t = await lostThenRetried()
    h.chain.timestamp = LATER
    h.makeRelayer.mockReturnValue(null)
    await t.run('7')
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
  })

  it('found done in the background: the member is told, and it is not reported as this request’s success', async () => {
    const t = await lostThenRetried()
    h.chain.used = true
    const out = await t.run('7')
    expect(out.error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
    expect(out.error.resumable).toBe(true)
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })).toEqual([])
    // Told once; the next press is a fresh request.
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_2', status: 'confirmed', txHash: '0x2' })) })
    await t.run('7')
    expect(t.buildIntent).toHaveBeenCalledTimes(1)
  })

  it('on another wager is not held up', async () => {
    const t = await lostThenRetried()
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_2', status: 'confirmed', txHash: '0x2' })) })
    await t.run('8')
    expect(t.buildIntent).toHaveBeenCalledTimes(1)
  })

  it('a second tap while the first is still being signed signs nothing', async () => {
    let release
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_1', status: 'confirmed', txHash: '0x1' })) })
    const buildIntent = vi.fn(() => new Promise((resolve) => { release = () => resolve(claim()) }))
    const t = setup({ buildIntent })
    let second
    await act(async () => {
      const first = t.view.result.current.run('7')
      await vi.waitFor(() => expect(release).toBeTypeOf('function'))
      second = t.view.result.current.run('7')
      await new Promise((r) => setTimeout(r, 0))
      release()
      second = await second
      await first
    })
    expect(second.error.code).toBe(OUTCOME_UNRESOLVED)
    expect(buildIntent).toHaveBeenCalledTimes(1)
  })
})

/** The very same request again: it may stand in for this run. */
describe('the same request after an unanswered one', () => {
  const same = () => ({ params: { wagerId: '7' }, targetContract: claim().targetContract })
  const again = async (options = {}) => {
    relayer()
    const t = setup({ wantedFor: same, ...options })
    await t.run(...(options.action === 'createWager' ? [] : ['7']))
    t.buildIntent.mockClear()
    return t
  }

  it('found done: success with the transaction, nothing sent', async () => {
    const t = await again()
    h.chain.used = true
    const out = await t.run('7')
    expect(out).toMatchObject({ via: 'relay', txHash: '0xchain' })
    expect(out.error).toBeUndefined()
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it('that names nothing it was about (createWager): says so, not success', async () => {
    const wager = { action: 'createWager', params: { metadataUri: 'x', creator: ME } }
    const t = await again({
      action: 'createWager',
      buildIntent: vi.fn(async () => claim(wager)),
      wantedFor: () => ({ params: { metadataUri: 'x' }, targetContract: claim().targetContract }),
    })
    h.chain.used = true
    const out = await t.run()
    expect(out.error.message).toBe(EARLIER_REQUEST_DONE_MESSAGE)
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it.each([
    ['NonceInvalidated', 'cancelled'],
    [null, 'used'],
  ])('a used nonce the chain explains as %s is never success', async (how) => {
    const t = await again()
    Object.assign(h.chain, { used: true, how })
    const out = await t.run('7')
    expect(out.error).toBeInstanceOf(Error)
    expect(t.view.result.current.status).not.toBe(INTENT_STATUS.CONFIRMED)
  })

  it('still unknown: asked about as the same request, nothing new signed', async () => {
    const t = await again()
    const asked = member()
    const out = await t.run('7')
    expect(asked[0].earlier).toBeUndefined()
    expect(out.error.message).toMatch(/could not confirm your request/)
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it('but not for other parameters, even with the same subject', async () => {
    const t = await again()
    h.chain.used = true
    const out = await t.run('7')
    expect(out.error).toBeUndefined()
    h.chain.used = false
    const other = await again({ wantedFor: () => ({ params: { wagerId: '7', extra: 1 }, targetContract: claim().targetContract }) })
    h.chain.used = true
    expect((await other.run('7')).error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
  })

  it('accepted: followed to its end', async () => {
    const t = await again()
    relayer({
      lookupIntent: vi.fn(async () => ({ state: 'accepted', intentId: 'in_1' })),
      pollStatus: vi.fn(async () => ({ status: 'confirmed', txHash: '0xpolled' })),
    })
    expect((await t.run('7')).txHash).toBe('0xpolled')
    expect(t.buildIntent).not.toHaveBeenCalled()
  })
})

/** declareWinner(A) got no answer; the member now declares B. */
describe('a different request after an unanswered one (B is never A)', () => {
  const A = '0x' + 'a0'.repeat(20)
  const B = '0x' + 'b0'.repeat(20)
  const declare = (winner, nonce) =>
    claim({ action: 'declareWinner', params: { wagerId: '7', winner, actor: ME }, uniquenessMarker: nonce })

  async function declaredAThenB(...choices) {
    relayer()
    const buildIntent = vi.fn(async (_id, winner) => declare(winner, winner === A ? marker('aa') : marker('bb')))
    const t = setup({ action: 'declareWinner', buildIntent })
    await t.run('7', A)
    buildIntent.mockClear()
    const asked = member(...choices)
    return { ...t, asked }
  }

  it('says an EARLIER request is open and what it was, and does not sign or report B', async () => {
    const t = await declaredAThenB()
    const out = await t.run('7', B)
    expect(t.asked[0]).toMatchObject({ earlier: true, details: { winner: A }, sentAt: expect.any(Number) })
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(out.error.message).toMatch(/earlier request is not confirmed yet \(declare 0xa0a0/)
    expect(out.error.message).toMatch(/Nothing new was sent/)
    expect(out.error.resumable).toBe(true)
  })

  it('sending the earlier one from the wallet sends A, and still says B was not sent', async () => {
    const t = await declaredAThenB('send')
    const out = await t.run('7', B)
    const { args } = decodeFunctionData({
      abi: parseAbi(['function declareWinnerWithSig(uint256, address, address, bytes32, uint256, uint256, bytes)']),
      data: t.sendTransaction.mock.calls[0][0].data,
    })
    expect(args[1].toLowerCase()).toBe(A)
    expect(out.error.message).toContain('declare 0xa0a0…a0a0 the winner of wager 7')
    expect(out.txHash).toBeUndefined()
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it.each([
    ['NonceInvalidated', /cancelled.*new request was not sent/],
    ['IntentNonceUsed', /went through.*declare 0xa0a0/],
  ])('the chain says %s: told so, B not sent in this run, and sent on the next', async (how, message) => {
    const t = await declaredAThenB()
    h.chain.used = true
    h.chain.how = how
    const out = await t.run('7', B)
    expect(out.error.message).toMatch(message)
    expect(t.buildIntent).not.toHaveBeenCalled()
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_2', status: 'confirmed', txHash: '0x2' })) })
    await t.run('7', B)
    expect(t.buildIntent).toHaveBeenCalledWith('7', B)
  })

  it('used and unexplained: told so, and B waits until it is read or dismissed', async () => {
    const t = await declaredAThenB()
    Object.assign(h.chain, { used: true, how: null })
    expect((await t.run('7', B)).error.message).toMatch(/either done or cancelled.*declare 0xa0a0/)
    expect((await t.run('7', B)).error.resumable).toBe(true)
    expect(t.buildIntent).not.toHaveBeenCalled()
    const [held] = listUnsettled({ chainId: 137, action: 'declareWinner', subject: '7', signer: ME })
    forgetUnsettled(held)
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_2', status: 'confirmed', txHash: '0x2' })) })
    await t.run('7', B)
    expect(t.buildIntent).toHaveBeenCalledWith('7', B)
  })

  it('an earlier one that can never execute is dropped and B goes ahead', async () => {
    const t = await declaredAThenB()
    h.chain.timestamp = LATER
    relayer({ relayIntent: vi.fn(async () => ({ intentId: 'in_2', status: 'confirmed', txHash: '0x2' })) })
    const out = await t.run('7', B)
    expect(t.buildIntent).toHaveBeenCalledWith('7', B)
    expect(out.txHash).toBe('0x2')
  })

  it('if the dialog was asked and the earlier one then reads as never sent, B is still not sent unasked', async () => {
    const lookupIntent = vi.fn(async () => null)
    const t = await declaredAThenB('check')
    lookupIntent.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue({ state: 'not_submitted' })
    relayer({ lookupIntent })
    const out = await t.run('7', B)
    expect(out.error.message).toMatch(/did not go through/)
    expect(out.error.notSent).toBe(true)
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
  })
})

describe('accepted is not done', () => {
  const stuck = () =>
    relayer({
      relayIntent: vi.fn(async () => ({ intentId: 'in_1', status: 'queued' })),
      pollStatus: vi.fn(async () => ({ status: 'submitted' })),
      lookupIntent: vi.fn(async () => ({ state: 'accepted', intentId: 'in_1' })),
    })

  it('is kept when polling ends, and the next press asks about it instead of signing a second', async () => {
    stuck()
    const t = setup()
    expect((await t.run('7')).status).toBe('pending')
    expect(listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })).toHaveLength(1)
    t.buildIntent.mockClear()
    const asked = member()
    const out = await t.run('7')
    expect(asked[0]).toMatchObject({ earlier: true, accepted: true, canCancel: true })
    expect(out.error.resumable).toBe(true)
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it.each([
    ['past its time and unused', { timestamp: LATER }, 'expired', 0],
    ['past its time by this device and the chain unreadable', { fail: true }, 'pending', 1],
  ])('%s', async (_name, chain, status, kept) => {
    stuck()
    Object.assign(h.chain, chain)
    const t = setup({ buildIntent: vi.fn(async () => claim({ validBefore: 1 })) })
    expect((await t.run('7')).status).toBe(status)
    expect(listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })).toHaveLength(kept)
  })
})

describe('what confirmed carries', () => {
  it('a cancelled nonce is never confirmed', async () => {
    Object.assign(h.chain, { used: true, how: 'NonceInvalidated' })
    relayer()
    const t = setup()
    const out = await t.run('7')
    expect(out.error.cancelled).toBe(true)
    expect(t.view.result.current.status).toBe(INTENT_STATUS.INVALIDATED)
  })

  it('a used nonce with unreadable events says done or cancelled, not either', async () => {
    Object.assign(h.chain, { used: true, how: null })
    relayer()
    const t = setup()
    const out = await t.run('7')
    expect(out.error.message).toContain(DONE_OR_CANCELLED_MESSAGE)
    expect(t.view.result.current.status).not.toBe(INTENT_STATUS.CONFIRMED)
    expect(t.selfSubmit).not.toHaveBeenCalled()
  })

  it('confirmed from the chain carries the transaction hash', async () => {
    h.chain.used = true
    relayer()
    const t = setup()
    expect((await t.run('7')).txHash).toBe('0xchain')
  })

  it('“already being sent” leaves the button usable, and an unmounted dialog releases the claim', async () => {
    relayer()
    let stop
    const host = new Promise((resolve) => { stop = resolve })
    const remove = setRelayDecisionHost(() => {
      stop()
      return new Promise(() => {})
    })
    const t = setup()
    let first
    let second
    await act(async () => {
      first = t.view.result.current.run('7')
      await host
      second = await t.view.result.current.run('7')
      remove()
      await first
    })
    expect(second.error.resumable).toBe(true)
    const third = await t.run('7')
    expect(third.error.message).not.toMatch(/already being sent/)
  })
})

describe('definite answers keep the old behaviour', () => {
  it('not taken → self-submit at once, nothing remembered, no question', async () => {
    const lookupIntent = vi.fn()
    relayer({ relayIntent: vi.fn(async () => Promise.reject(new RelayerUnavailable('busy'))), lookupIntent })
    const asked = member()
    const t = setup()
    await t.run('7')
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
    expect(lookupIntent).not.toHaveBeenCalled()
    expect(asked).toHaveLength(0)
    expect(window.localStorage.getItem('fw_relay_unsettled_v1')).toBeNull()
  })

  it('a relayed "failed" whose nonce the chain shows used is reported done', async () => {
    h.chain.used = true
    relayer({
      relayIntent: vi.fn(async () => ({ intentId: 'in_1', status: 'queued' })),
      pollStatus: vi.fn(async () => ({ status: 'failed', reason: 'reverted' })),
    })
    const t = setup()
    const out = await t.run('7')
    expect(out.error).toBeUndefined()
    expect(t.view.result.current.status).toBe(INTENT_STATUS.CONFIRMED)
  })
})

describe('a nonce that reads used with no readable event', () => {
  const unsettled = () => listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })
  const usedUnknown = () => Object.assign(h.chain, { used: true, how: null })

  it.each([
    ['as the answer to the post', false],
    ['on a later press', true],
  ])('%s: kept, told it cannot be told yet, and settled once the events can be read', async (_name, later) => {
    relayer()
    const t = setup({ wantedFor: () => ({ params: { wagerId: '7' }, targetContract: claim().targetContract }) })
    if (later) await t.run('7')
    usedUnknown()
    const out = await t.run('7')
    expect(out.error.message).toContain(DONE_OR_CANCELLED_MESSAGE)
    expect(out.error.resumable).toBe(true)
    expect(unsettled()).toHaveLength(1)
    h.chain.how = 'IntentNonceUsed'
    t.buildIntent.mockClear()
    expect((await t.run('7')).txHash).toBe('0xchain')
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(unsettled()).toEqual([])
  })

  it('a different request about it is kept too', async () => {
    relayer()
    const t = setup()
    await t.run('7')
    usedUnknown()
    const out = await t.run('7')
    expect(out.error.message).toContain(DONE_OR_CANCELLED_MESSAGE)
    expect(unsettled()).toHaveLength(1)
  })
})

describe('the relayer says it failed while the signature is still good', () => {
  const unsettled = () => listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })
  const failing = () =>
    relayer({
      relayIntent: vi.fn(async () => ({ intentId: 'in_1', status: 'queued' })),
      pollStatus: vi.fn(async () => ({ status: 'failed', reason: 'reverted' })),
      lookupIntent: vi.fn(async () => ({ state: 'accepted', intentId: 'in_1', status: 'failed' })),
    })

  it('is kept, and the next press offers it for sending or cancelling instead of signing a second', async () => {
    failing()
    const t = setup()
    const first = await t.run('7')
    expect(first.error.message).toMatch(/relayer says your request failed.*still go through/)
    expect(first.error.resumable).toBe(true)
    expect(unsettled()).toHaveLength(1)
    t.buildIntent.mockClear()
    const asked = member()
    await t.run('7')
    expect(asked[0]).toMatchObject({ failed: true, canSend: true, canCancel: true })
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it('is dropped once it can no longer execute', async () => {
    failing()
    h.chain.timestamp = LATER
    const t = setup()
    const out = await t.run('7')
    expect(out.error.message).toBe('reverted')
    expect(unsettled()).toEqual([])
  })

  it('and is no verdict when the chain cannot be read', async () => {
    failing()
    h.chain.fail = true
    const t = setup()
    const out = await t.run('7')
    expect(out.status).toBe('pending')
    expect(out.error).toBeUndefined()
    expect(unsettled()).toHaveLength(1)
  })
})

/** What a button named "Check this request" does: it may only check. */
describe('check()', () => {
  const same = () => ({ params: { wagerId: '7' }, targetContract: claim().targetContract })
  const check = async (t) => {
    let out
    await act(async () => {
      out = await t.view.result.current.check('7')
    })
    return out
  }
  const open = async (over = {}) => {
    relayer()
    const t = setup({ wantedFor: same, ...over })
    await t.run('7')
    t.buildIntent.mockClear()
    return t
  }
  const nothingSent = (t) => {
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
  }

  it('with the record gone, says so and signs nothing', async () => {
    relayer()
    const t = setup({ wantedFor: same })
    expect(await check(t)).toEqual({ via: 'relay', status: 'no-record' })
    nothingSent(t)
  })

  it('about another wager: leaves the request just made alone and signs nothing', async () => {
    const t = await open()
    let out
    await act(async () => {
      out = await t.view.result.current.check('8')
    })
    expect(out.status).toBe('no-record')
    nothingSent(t)
    expect(listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })).toHaveLength(1)
  })

  describe('from another account or network', () => {
    const OTHER = '0x00000000000000000000000000000000000000cc'
    const opened = async () => {
      const seen = { account: ME }
      const t = await open({ getAccount: async () => seen.account })
      return { t, seen }
    }
    it.each([
      ['another account', { account: OTHER }, /connect account 0x0000…00bb/i],
      ['an account that cannot be read', { account: null }, /connect account 0x0000…00bb/i],
      ['another network', { chainId: 8453 }, /switch your wallet to Polygon/i],
    ])('%s: says what is needed, never "no record", and keeps the check', async (_name, change, needed) => {
      const { t, seen } = await opened()
      if ('account' in change) seen.account = change.account
      if (change.chainId) {
        t.props.chainId = change.chainId
        t.view.rerender()
      }
      const out = await check(t)
      expect(out.status).toBe('cannot-look')
      expect(out.error.message).toMatch(needed)
      expect(out.error.message).toMatch(/may still go through/)
      expect(out.error.message).not.toMatch(/no longer waiting|start it again/i)
      expect(out.error.code).toBe(OUTCOME_UNRESOLVED)
      expect(out.error.resumable).toBe(true)
      nothingSent(t)
    })

    it('also after a reload, when this session cannot say who is asking', async () => {
      relayer()
      const t = setup({ wantedFor: same, getAccount: async () => null })
      const out = await check(t)
      expect(out.status).toBe('cannot-look')
      expect(out.error.message).toMatch(/connect the account/i)
      nothingSent(t)
    })
  })

  describe('a request settled somewhere else since', () => {
    const elsewhere = async (over) => {
      const t = await open(over)
      forgetUnsettled(claim())
      return t
    }

    it('done: reported done with its transaction, never "start again"', async () => {
      const t = await elsewhere()
      h.chain.used = true
      const out = await check(t)
      expect(out).toMatchObject({ txHash: '0xchain' })
      expect(out.error).toBeUndefined()
      expect(t.view.result.current.status).toBe(INTENT_STATUS.CONFIRMED)
      nothingSent(t)
    })

    it('done, seen from another account and network: the same', async () => {
      const seen = { account: ME }
      const t = await elsewhere({ getAccount: async () => seen.account })
      seen.account = null
      t.props.chainId = 8453
      t.view.rerender()
      h.chain.used = true
      expect(await check(t)).toMatchObject({ txHash: '0xchain' })
    })

    it('done or cancelled and unreadable which: says so', async () => {
      const t = await elsewhere()
      Object.assign(h.chain, { used: true, how: null })
      expect((await check(t)).error.message).toContain(DONE_OR_CANCELLED_MESSAGE)
      nothingSent(t)
    })

    it('not provably settled: kept again, and said to be open', async () => {
      const t = await elsewhere()
      const out = await check(t)
      expect(out.error.resumable).toBe(true)
      expect(out.error.message).toMatch(/could not confirm your request/)
      expect(listUnsettled({ chainId: 137, action: 'claimPayout', subject: '7', signer: ME })).toHaveLength(1)
      nothingSent(t)
    })

    it('an EARLIER request done elsewhere is not this press’s success', async () => {
      relayer()
      rememberUnsettled(claim())
      const t = setup({ wantedFor: () => ({ params: { wagerId: '7', other: 1 } }) })
      await t.run('7') // asked about the earlier one, left open
      forgetUnsettled(claim())
      h.chain.used = true
      const out = await check(t)
      expect(out.error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
      expect(out.error.resumable).toBeFalsy()
      nothingSent(t)
    })
  })

  it('checks the earlier request the last press was about, not "no record"', async () => {
    relayer()
    rememberUnsettled(claim())
    const t = setup({ wantedFor: () => ({ params: { wagerId: '7', other: 1 } }) })
    await t.run('7')
    const out = await check(t)
    expect(out.status).toBeUndefined()
    expect(out.error.message).toMatch(/earlier request is not confirmed yet/i)
    nothingSent(t)
  })

  it('never goes on to sign or send when the request turns out never taken', async () => {
    const t = await open()
    relayer({ lookupIntent: vi.fn(async () => ({ state: 'not_submitted' })) })
    expect((await check(t)).error.message).toBe(NOT_SENT_MESSAGE)
    nothingSent(t)
  })

  it('reports done as done, also where nothing names what it was about', async () => {
    const t = await open({ subjectFor: () => subjectOf({ wagerId: '7' }) })
    h.chain.used = true
    expect((await check(t)).txHash).toBe('0xchain')
    nothingSent(t)
  })

  it('reports a done membership-style request (no subject) as done', async () => {
    const extend = { action: 'extendMembership', params: { role: '0x01', member: ME } }
    relayer()
    const t = setup({
      action: 'extendMembership',
      buildIntent: vi.fn(async () => claim(extend)),
      subjectFor: () => '',
      wantedFor: () => ({ params: { role: '0x01' }, targetContract: claim().targetContract }),
    })
    await t.run()
    h.chain.used = true
    let out
    await act(async () => {
      out = await t.view.result.current.check()
    })
    expect(out).toMatchObject({ txHash: '0xchain' })
    expect(out.error).toBeUndefined()
  })
})

/** Two tabs: the other one holds the send, so this one signs nothing and must not borrow its outcome. */
describe('refused because another send holds the claim', () => {
  const create = (opponent) => ({ action: 'createWager', params: { opponent, creator: ME } })
  const A = '0x00000000000000000000000000000000000000a1'
  const B = '0x00000000000000000000000000000000000000b2'
  const theirs = claim(create(A))

  const refused = async ({ action = 'createWager', key = '', wants, record = theirs } = {}) => {
    relayer()
    const t = setup({ action, subjectFor: () => key, wantedFor: () => wants })
    const release = await claimSend(`137:${action}:${key}`)
    if (record) rememberUnsettled(record)
    const out = await t.run()
    release()
    return { t, out }
  }
  const check = async (t) => {
    let out
    await act(async () => {
      out = await t.view.result.current.check()
    })
    return out
  }
  const wantsB = { params: { opponent: B }, targetContract: claim().targetContract }
  const notSuccess = (t, out) => {
    expect(out.error).toBeTruthy()
    expect(out.txHash).toBeUndefined()
    expect(t.view.result.current.status).not.toBe(INTENT_STATUS.CONFIRMED)
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
  }

  it('says another request is being sent, not this one', async () => {
    const { out } = await refused({ wants: wantsB })
    expect(out.error.message).toMatch(/^Another request is being sent \(create a wager against 0x0000…00a1\)\. Yours was not sent\./)
  })

  it('a check never reports the other request as this one’s success', async () => {
    const { t } = await refused({ wants: wantsB })
    h.chain.used = true
    const out = await check(t)
    notSuccess(t, out)
    expect(out.error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
  })

  it('also with the other record gone', async () => {
    const { t } = await refused({ wants: wantsB })
    forgetUnsettled(theirs)
    h.chain.used = true
    const out = await check(t)
    notSuccess(t, out)
    expect(out.error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
  })

  it('cancelled elsewhere: says the new one was not sent', async () => {
    const { t } = await refused({ wants: wantsB })
    forgetUnsettled(theirs)
    Object.assign(h.chain, { used: true, how: 'NonceInvalidated' })
    const out = await check(t)
    expect(out.error.message).toMatch(/earlier request .* is cancelled.*new request was not sent/i)
  })

  it('two tabs buying different tiers', async () => {
    const tier = (n) => ({ role: '0x01', tier: n })
    const record = claim({ action: 'purchaseTier', params: { ...tier(1), member: ME } })
    const { t, out } = await refused({ action: 'purchaseTier', wants: { params: tier(2), targetContract: claim().targetContract }, record })
    expect(out.error.message).toMatch(/^Another request is being sent/)
    h.chain.used = true
    const checked = await check(t)
    notSuccess(t, checked)
    expect(checked.error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
  })

  it('the same request is preferred over an older different one', async () => {
    rememberUnsettled(theirs)
    const mine = claim({ ...create(B), uniquenessMarker: marker('bb') })
    const { t, out } = await refused({ wants: wantsB, record: mine })
    expect(out.error.message).toMatch(/already being sent/)
    h.chain.used = true
    expect((await check(t)).txHash).toBe('0xchain')
  })

  describe('before the other one has signed anything', () => {
    it('a check says this one was not sent', async () => {
      const { t, out } = await refused({ wants: wantsB, record: null })
      expect(out.error.message).toMatch(/Another request is being sent\. Yours was not sent\./)
      const checked = await check(t)
      expect(checked.error.message).toMatch(/Your request was not sent, because another one was being sent/)
      expect(checked.error.notSent).toBe(true)
      expect(t.buildIntent).not.toHaveBeenCalled()
    })

    it('and settles theirs as an earlier one once it is recorded', async () => {
      const { t } = await refused({ wants: wantsB, record: null })
      rememberUnsettled(theirs)
      h.chain.used = true
      const out = await check(t)
      notSuccess(t, out)
      expect(out.error.message).toContain(EARLIER_REQUEST_DONE_MESSAGE)
    })
  })
})

describe('a device clock that is wrong', () => {
  const HOUR = 3600 * 1000
  const later = (ms) => vi.spyOn(Date, 'now').mockReturnValue(NOW * 1000 + ms)

  it.each([
    ['the chain says it is not past', () => {}, /it can still go through on Polygon until/],
    ['the chain cannot be read', () => (h.chain.fail = true), /we could not read Polygon to tell whether that has passed/],
  ])('fast: %s, so the time limit is not said to have passed', async (_name, chain, said) => {
    relayer()
    const t = setup()
    later(2 * HOUR)
    chain()
    const out = await t.run('7')
    vi.restoreAllMocks()
    expect(out.error.message).toMatch(said)
    expect(out.error.message).not.toMatch(/has passed,/)
  })

  it('polling is not ended early as expired', async () => {
    let polls = 0
    relayer({
      relayIntent: vi.fn(async () => ({ intentId: 'in_1', status: 'queued' })),
      pollStatus: vi.fn(async () => (++polls < 3 ? { status: 'pending' } : { status: 'confirmed', txHash: '0xrelayed' })),
    })
    const t = setup({ maxPollMs: 5000 })
    let n = 0
    // Jumps a day forward while it polls.
    vi.spyOn(Date, 'now').mockImplementation(() => NOW * 1000 + (polls ? 24 * HOUR : 0) + n++)
    const out = await t.run('7')
    vi.restoreAllMocks()
    expect(out.txHash).toBe('0xrelayed')
    expect(polls).toBe(3)
  })
})
