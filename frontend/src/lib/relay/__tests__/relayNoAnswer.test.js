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
  chain: { used: false, timestamp: 1000n, fail: false },
}))
vi.mock('../intentClient', () => ({ makeRelayer: h.makeRelayer }))
vi.mock('../../chains/publicClient', () => ({
  getPublicClient: () => ({
    getBlock: async () => {
      if (h.chain.fail) throw new Error('rpc down')
      return { number: 5n, timestamp: h.chain.timestamp }
    },
  }),
}))
vi.mock('../../chains/readContract', () => ({ readContract: vi.fn(async () => h.chain.used) }))

import { useIntentAction, INTENT_STATUS, EARLIER_REQUEST_DONE_MESSAGE } from '../useIntentAction'
import { setRelayDecisionHost } from '../relayDecision'
import { findUnsettled, rememberUnsettled, subjectOf } from '../sentIntent'
import { OUTCOME_UNRESOLVED } from '../../chains/receiptOutcome'

const ME = '0x00000000000000000000000000000000000000bb'
const REGISTRY = '0x00000000000000000000000000000000000000aa'
const marker = (n) => '0x' + n.repeat(32)

const claim = (over = {}) => ({
  intentClass: 'signer-attributed',
  chainId: 137,
  action: 'claimPayout',
  targetContract: REGISTRY,
  params: { wagerId: '7', claimant: ME },
  signature: '0x1234',
  validAfter: 0,
  validBefore: 5000,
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
  return { ...props, view, run }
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
  h.chain = { used: false, timestamp: 1000n, fail: false }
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
    h.chain.timestamp = 5001n
    relayer()
    const t = setup()
    await t.run('7')
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
  })

  it('does not treat an unreadable chain as unused or expired', async () => {
    h.chain = { used: false, timestamp: 9999n, fail: true }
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

describe('what the member can do about it', () => {
  it('send it: the SAME signed request from their wallet, never a fresh action', async () => {
    relayer()
    const asked = member('send')
    const t = setup()
    const out = await t.run('7')
    expect(asked[0]).toMatchObject({ canSend: true, canCancel: true, validBefore: 5000 })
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
    expect(findUnsettled({ chainId: 137, action: 'claimPayout', subject: '7' })).toBeNull()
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
      authorization: { from: ME, value: '1', validAfter: '0', validBefore: '5000', nonce: marker('aa'), v: 27, r: marker('01'), s: marker('02') },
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
    h.chain.timestamp = 5001n
    h.makeRelayer.mockReturnValue(null)
    await t.run('7')
    expect(t.selfSubmit).toHaveBeenCalledTimes(1)
  })

  it('about the same thing that turned out done: success, nothing sent', async () => {
    const t = await lostThenRetried()
    h.chain.used = true
    const out = await t.run('7')
    expect(out.error).toBeUndefined()
    expect(t.buildIntent).not.toHaveBeenCalled()
  })

  it('that could be a second wager: says the earlier one went through, then lets the next run proceed', async () => {
    const wager = claim({ action: 'createWager', params: { creator: ME }, authorization: { from: ME } })
    const t = await lostThenRetried({ action: 'createWager', buildIntent: vi.fn(async () => wager) }, [])
    h.chain.used = true
    const out = await t.run()
    expect(out.error.message).toBe(EARLIER_REQUEST_DONE_MESSAGE)
    expect(t.buildIntent).not.toHaveBeenCalled()
    expect(t.selfSubmit).not.toHaveBeenCalled()
    expect(findUnsettled({ chainId: 137, action: 'createWager', subject: '' })).toBeNull()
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
