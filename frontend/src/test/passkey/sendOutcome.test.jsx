/**
 * B-054: after the member signed, only the bundler's own refusal means that nothing went through. Every
 * other answer is "we do not know", in the error, on the screen, and for the automatic second attempt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { toWebAuthnAccount } from 'viem/account-abstraction'
import TxProgressOverlay from '../../components/wallet/TxProgressOverlay'
import { isIncompleteOutcome } from '../../lib/chains/receiptOutcome'
import { CeremonyCancelled } from '../../lib/passkey/credentials'
import { sendPasskeyBatch } from '../../lib/passkey/sendBatch'
import { isSponsorshipUnavailable, readSendError, refusedOutright } from '../../lib/passkey/sendError'
import { __resetTxProgress, beginTx, failTx, publishLifecycle } from '../../lib/passkey/txProgressBus'
import { bundlerRail, httpAnswer, rpcAnswer, timeout } from '../fixtures/bundler'

vi.mock('../../config/networks', async (original) => ({
  ...(await original()),
  getNetwork: () => ({ passkey: { bundlerUrls: ['https://a.test'] } }),
}))

const ADDRESS = '0x000000000000000000000000000000000000a11c'
const PAGE = { page: [502, '<html>Bad gateway 8c1faa31b0</html>'] }
const REFUSED = { rpc: [-32500, "UserOperation reverted during simulation with reason: AA21 didn't pay prefund"] }
const NO_DEPOSIT = { rpc: [-32500, 'UserOperation reverted during simulation with reason: AA31 paymaster deposit too low'] }
const NONCE_USED = { rpc: [-32500, 'UserOperation reverted during simulation with reason: AA25 invalid account nonce'] }
const UNKNOWN = /this may have gone through\. we got no clear answer/i

/** As WalletContext does it: the lifecycle and then the error reach the overlay. */
async function send(buildAccount, { beforeSend } = {}) {
  beginTx({ chainId: 137 })
  try {
    return await sendPasskeyBatch({
      chainId: 137,
      address: ADDRESS,
      calls: [{ target: ADDRESS, data: '0x', value: 0n }],
      onState: publishLifecycle,
      beforeSend,
      deps: {
        knownCredentials: () => [
          { address: ADDRESS, credentialId: 'c', publicKey: { x: `0x${'1'.repeat(64)}`, y: `0x${'2'.repeat(64)}` } },
        ],
        probeRelayer: async () => ({ healthy: false }),
        probeBundler: async () => ({ healthy: true }),
        resolveOwnerIndex: async () => 0,
        buildAccount,
      },
    })
  } catch (err) {
    failTx(err.shortMessage || err.message)
    return err
  }
}

beforeEach(() => {
  __resetTxProgress()
  render(<TxProgressOverlay />)
})
afterEach(() => vi.unstubAllGlobals())

const run = async (...args) => {
  let out
  await act(async () => {
    out = await send(...args)
  })
  return out
}

function expectUnknown(err) {
  expect(err.code).toBe('OUTCOME_UNRESOLVED')
  expect(isIncompleteOutcome(err)).toBe(true)
  expect(err.message).toMatch(UNKNOWN)
  expect(screen.getByText('Not confirmed')).toBeInTheDocument()
  expect(screen.getByText(UNKNOWN)).toBeInTheDocument()
  expect(screen.queryByText(/transaction failed/i)).toBeNull()
  expect(screen.queryByText(/you pay gas|gas sponsored/i)).toBeNull()
  expect(screen.queryByText(/^\d+s$/)).toBeNull() // nothing is running any more
}

describe('signed, and no refusal: never "failed"', () => {
  const pageBeforeSigning = (pays) => {
    if (pays) throw httpAnswer(503, 'paymaster endpoint down')
  }

  it.each([
    ['an unsponsored send that times out', ['silent'], { sponsored: false }, 1],
    ['an unsponsored send answered with a page that spells AA21', [{ page: [503, '8c1faa21b0'] }], { sponsored: false }, 1],
    ['a sponsored failure before signing, then a retry that times out', ['silent'], { prepare: pageBeforeSigning }, 1],
    ['a sponsored send that answers AA25', [NONCE_USED], {}, 1],
    ['a sponsored send the bundler already knows', [{ rpc: [-32602, 'Already known'] }], {}, 1],
    ['a sponsored send that times out, then a refused retry', ['silent', REFUSED], {}, 2],
    ['a refused sponsorship, then a retry that times out', [NO_DEPOSIT, 'silent'], {}, 2],
    ['a refused sponsorship, then AA25', [NO_DEPOSIT, NONCE_USED], {}, 2],
  ])('%s', async (_name, answers, account, sends) => {
    const { sent, buildAccount } = bundlerRail({ 'a.test': [...answers] })
    expectUnknown(await run(buildAccount(account)))
    expect(sent).toHaveLength(sends)
    expect(new Set(sent.map((s) => s.nonce)).size).toBe(1)
  })

  it('a prompt closed on the second attempt says nothing about the first', async () => {
    const { buildAccount } = bundlerRail({ 'a.test': ['silent'] })
    const sign = (pays) => {
      if (!pays) throw new CeremonyCancelled()
    }
    expectUnknown(await run(buildAccount({ sign })))
  })

  it('a page that spells AA31 is no refusal: without a nonce to pin, no second operation is sent', async () => {
    const { sent, buildAccount } = bundlerRail({ 'a.test': [PAGE, { hash: '0x2' }] })
    expectUnknown(await run(buildAccount({ getNonce: async () => Promise.reject(new Error('rpc down')) })))
    expect(sent).toHaveLength(1)
  })

  it('one bundler did not answer and the next one refuses: the first may still hold it', async () => {
    const { sent, buildAccount } = bundlerRail({ 'a.test': ['silent'], 'b.test': [REFUSED] })
    expectUnknown(await run(buildAccount({ sponsored: false })))
    expect(sent.map((s) => s.host)).toEqual(['a.test', 'b.test'])
  })
})

describe('known: an ordinary error, or the automatic self-paid attempt', () => {
  const failed = (err, text) => {
    expect(isIncompleteOutcome(err)).toBe(false)
    expect(screen.getByText('Transaction failed')).toBeInTheDocument()
    expect(screen.getByText(text)).toBeInTheDocument()
    expect(screen.queryByText(/nothing was sent|may have gone through/i)).toBeNull()
  }

  it.each([
    ['AA31', [NO_DEPOSIT], {}],
    ['the paymaster by code alone', [{ rpc: [-32504, 'throttled'] }], {}],
    ['an expired operation by code alone', [{ rpc: [-32503, 'out of time range'] }], {}],
    ['no answer', ['silent'], {}],
    ['a proxy page', [PAGE], {}],
    ['a paymaster endpoint that is down before signing', [], { prepare: (pays) => { if (pays) throw httpAnswer(503, 'x') } }],
    ['a paymaster endpoint that times out before signing', [], { prepare: (pays) => { if (pays) throw timeout() } }],
    ['a paymaster endpoint that says no', [], { prepare: (pays) => { if (pays) throw rpcAnswer(-32000, 'quota_exceeded; self-submit') } }],
  ])('%s: the member pays, with the same nonce', async (_name, answers, account) => {
    const { sent, buildAccount } = bundlerRail({ 'a.test': [...answers, { hash: '0x2' }] })
    const build = buildAccount({ ...account, getNonce: async () => 7n })
    expect(await run(build)).toMatchObject({ state: 'included', sponsored: false, userOpHash: '0x2' })
    expect(build).toHaveBeenCalledTimes(2)
    expect(sent.at(-1)).toMatchObject({ sponsored: false })
    expect(sent.every((s) => s.nonce === '0x7')).toBe(true)
    expect(screen.getByText('You pay gas')).toBeInTheDocument()
  })

  it('the operation itself is refused: no second attempt', async () => {
    const { sent, buildAccount } = bundlerRail({ 'a.test': [REFUSED] })
    failed(await run(buildAccount()), /does not have sufficient funds/i)
    expect(sent).toHaveLength(1)
  })

  it('both refused: failed, not unknown', async () => {
    const { buildAccount } = bundlerRail({ 'a.test': [NO_DEPOSIT, REFUSED] })
    failed(await run(buildAccount()), /does not have sufficient funds/i)
  })

  it('sponsorship refused, then no answer before the second prompt: nothing can land', async () => {
    const prepare = (pays) => {
      if (!pays) throw timeout()
    }
    const { sent, buildAccount } = bundlerRail({ 'a.test': [NO_DEPOSIT] })
    failed(await run(buildAccount({ prepare })), 'The request took too long to respond.')
    expect(sent).toHaveLength(1)
  })

  it('a closed prompt is a no: not asked again, and nobody pays', async () => {
    const { sent, buildAccount } = bundlerRail({ 'a.test': [] })
    const build = buildAccount({
      sign: () => {
        throw Object.assign(new Error('Failed to request credential.'), {
          name: 'WebAuthnP256.CredentialRequestFailedError',
          cause: new CeremonyCancelled(),
        })
      },
    })
    failed(await run(build), 'Failed to request credential.')
    expect(build).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(0)
  })

  it('stopped by the caller on the first attempt: its own error', async () => {
    const stop = new Error('switched to another key')
    const { sent, buildAccount } = bundlerRail({ 'a.test': [] })
    expect(await run(buildAccount(), { beforeSend: () => { throw stop } })).toBe(stop)
    expect(sent).toHaveLength(0)
  })
})

describe('a prompt that was stopped, as real viem reports it', () => {
  /** The real WebAuthn account, so the error is wrapped as the app receives it. */
  const prompt = (getFn) => () =>
    toWebAuthnAccount({
      credential: { id: 'c', publicKey: `0x${'1'.repeat(128)}` },
      getFn,
      rpId: 'localhost',
    }).sign({ hash: `0x${'3'.repeat(64)}` })
  const rejects = (name) => async () => {
    throw new DOMException('stopped', name)
  }

  it.each(['NotAllowedError', 'AbortError', 'SecurityError', 'NotReadableError', 'UnknownError'])(
    '%s: no second prompt, and nobody pays',
    async (name) => {
      const get = vi.fn(rejects(name))
      const { sent, buildAccount } = bundlerRail({ 'a.test': [] })
      const build = buildAccount({ sign: prompt(get) })
      const err = await run(build)
      expect(err.name).toBe('Authentication.SignFailedError')
      expect(isIncompleteOutcome(err)).toBe(false)
      expect(get).toHaveBeenCalledTimes(1)
      expect(build).toHaveBeenCalledTimes(1)
      expect(sent).toHaveLength(0)
    }
  )

  it.each(['AbortError', 'SecurityError'])('a bare %s before signing is not retried either', async (name) => {
    const { buildAccount } = bundlerRail({ 'a.test': [] })
    const build = buildAccount({ sign: rejects(name) })
    await run(build)
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('an endpoint that was aborted before answering is still an endpoint that did not answer', () => {
    const err = Object.assign(httpAnswer(0, 'aborted'), { cause: new DOMException('aborted', 'AbortError') })
    expect(readSendError(err)).toBe('unknown')
  })
})

describe('reading one error', () => {
  const wrap = (cause) => Object.assign(new Error('An error occurred. AA21'), { name: 'InsufficientPrefundError', cause })

  it.each([
    ['unknown', httpAnswer(503, '8c1faa21b0 AA21 execution reverted')],
    ['unknown', timeout()],
    ['unknown', new Error('AA21 with no bundler behind it')],
    ['unknown', rpcAnswer(-32603, 'request 8c1faa21b0 failed')],
    ['unknown', rpcAnswer(-32603, 'request 8c1faa31b0 failed')],
    ['unknown', rpcAnswer(-32602, 'Invalid params')],
    // The request is ours, and viem writes it into the message.
    ['unknown', rpcAnswer(-32603, 'internal error', { memo: 'AA21 execution reverted' })],
    // No answer, anywhere in the chain, outweighs a refusal.
    ['unknown', Object.assign(httpAnswer(502, 'x'), { cause: rpcAnswer(-32500, 'AA21') })],
    ['unknown', Object.assign(timeout(), { cause: rpcAnswer(-32500, 'AA21') })],
    ['taken', rpcAnswer(-32500, 'AA10 sender already constructed')],
    ['taken', rpcAnswer(-32603, 'replacement transaction underpriced')],
    ['sponsor', rpcAnswer(-32603, 'AA33 reverted (or OOG)')],
    ['sponsor', rpcAnswer(-32505, 'stake')],
    ['operation', rpcAnswer(-32603, 'AA23 reverted: account validation')],
    ['operation', rpcAnswer(-32521, 'execution reverted: ERC20: transfer amount exceeds balance')],
    ['refused', rpcAnswer(-32507, 'signature')],
  ])('%s', (kind, err) => {
    expect(readSendError(err)).toBe(kind)
    // viem wraps it, in classes chosen from the same text.
    expect(readSendError(wrap(wrap(err)))).toBe(kind)
    expect(refusedOutright(err)).toBe(['sponsor', 'operation', 'refused'].includes(kind))
    expect(isSponsorshipUnavailable(err)).toBe(['unknown', 'sponsor', 'refused'].includes(kind))
  })

  it('an unresolved outcome stays one, whatever it wraps', () => {
    expect(refusedOutright(Object.assign(new Error('x', { cause: rpcAnswer(-32500, 'AA21') }), { code: 'OUTCOME_UNRESOLVED' }))).toBe(false)
  })
})
