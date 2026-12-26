import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { ACCOUNT, OWNER } from './fixtures'
import { closeCall, gasLimit } from '../../lib/hashperp/calls'

const wallet = vi.hoisted(() => ({ current: {} }))
const active = vi.hoisted(() => ({ current: {} }))
const passkey = vi.hoisted(() => ({ supported: true, reason: null }))
const estimateGas = vi.fn()

vi.mock('../../hooks/useWalletManagement', () => ({ useWallet: () => wallet.current }))
vi.mock('../../hooks/useActiveAccount', () => ({ useActiveAccount: () => active.current }))
vi.mock('../../config/passkeySupport', () => ({ getPasskeySupport: () => ({ ...passkey }) }))
vi.mock('../../lib/chains/publicClient', () => ({ getPublicClient: () => ({ estimateGas }) }))

const { useHashPerpTrade } = await import('../../hooks/useHashPerpTrade')

const call = closeCall({ account: ACCOUNT, id: 1n, value: 7n })
const wait = vi.fn()
// The mined transaction's logs ride back with the result: the view reads the position number from them.
const LOGS = [{ address: ACCOUNT, topics: ['0x01'], data: '0x' }]
const sendTransaction = vi.fn()
const sendCalls = vi.fn()
const submit = vi.fn()
const signer = { sendTransaction }

beforeEach(() => {
  vi.clearAllMocks()
  passkey.supported = true
  passkey.reason = null
  estimateGas.mockResolvedValue(100_000n)
  wait.mockResolvedValue({ hash: '0xmined', logs: LOGS })
  sendTransaction.mockResolvedValue({ hash: '0xsent', wait })
  wallet.current = { address: OWNER, chainId: 63, signer, sendCalls, switchNetwork: vi.fn() }
  active.current = { identity: { mode: 'personal' }, submit }
})

const run = async (result) => {
  let out
  let failure
  await act(async () => {
    try {
      out = await result.current.execute(call)
    } catch (err) {
      failure = err
    }
  })
  if (failure) throw failure
  return out
}

describe('useHashPerpTrade', () => {
  it('sends on the market chain with an explicit gas limit and waits', async () => {
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(result.current.writeRail.kind).toBe('signer-same-chain')
    expect(await run(result)).toEqual({ status: 'mined', txHash: '0xmined', logs: LOGS })
    expect(sendTransaction).toHaveBeenCalledWith({
      to: ACCOUNT, value: 7n, data: call.data, gasLimit: gasLimit(100_000n),
    })
    expect(wallet.current.switchNetwork).not.toHaveBeenCalled()
  })

  it('switches first when the wallet is elsewhere', async () => {
    const settledSend = vi.fn().mockResolvedValue({ hash: '0xsent', wait })
    let rerender
    const switchNetwork = vi.fn(async () => {
      wallet.current = { ...wallet.current, chainId: 63, signer: { sendTransaction: settledSend } }
      rerender()
    })
    wallet.current = { ...wallet.current, chainId: 137, switchNetwork }
    const hook = renderHook(() => useHashPerpTrade(63))
    rerender = hook.rerender
    expect(hook.result.current.writeRail.kind).toBe('signer-switch')
    // Outside act(): the switch lands as a re-render, which act() would hold back until the end.
    await hook.result.current.execute(call)
    expect(switchNetwork).toHaveBeenCalledWith(63)
    expect(settledSend).toHaveBeenCalled()
    expect(sendTransaction).not.toHaveBeenCalled()
  })

  it('sends nothing when the switch is refused, and names both networks', async () => {
    wallet.current = { ...wallet.current, chainId: 137, switchNetwork: vi.fn().mockRejectedValue(new Error('no')) }
    const { result } = renderHook(() => useHashPerpTrade(63))
    await expect(run(result)).rejects.toThrow(/Mordor.*Polygon.*nothing has been signed/)
    expect(sendTransaction).not.toHaveBeenCalled()
  })

  it('states why a passkey cannot sign here, naming the way out, and sends nothing', async () => {
    passkey.supported = false
    wallet.current = { ...wallet.current, loginMethod: 'passkey', signer: null }
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(result.current.writeRail.kind).toBe('unavailable')
    expect(result.current.writeRail.reason).toMatch(/Passkey transactions are not available on .*Mordor\. Connect a wallet that can sign there/)
    await expect(run(result)).rejects.toThrow(/Connect a wallet/)
    expect(sendCalls).not.toHaveBeenCalled()
  })

  it('uses a signer when there is one, however the member logged in', async () => {
    // The rail is a property of the signer. Mordor has no bundler, and a session that logged in
    // with a passkey and holds a signer can still sign there.
    passkey.supported = false
    wallet.current = { ...wallet.current, loginMethod: 'passkey' }
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(result.current.writeRail.kind).toBe('signer-same-chain')
    expect(await run(result)).toEqual({ status: 'mined', txHash: '0xmined', logs: LOGS })
    expect(sendTransaction).toHaveBeenCalledTimes(1)
    expect(sendCalls).not.toHaveBeenCalled()
  })

  it('targets the market chain on the passkey rail and does not call an unmined op done', async () => {
    wallet.current = { ...wallet.current, loginMethod: 'passkey', signer: null }
    sendCalls.mockResolvedValue({ state: 'submitted' })
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(await run(result)).toEqual({ status: 'submitted', txHash: null })
    expect(sendCalls.mock.calls[0][1]).toEqual({ chainId: 63 })
  })

  it('proposes from a vault on the market chain, and refuses one operated elsewhere', async () => {
    active.current = { identity: { mode: 'vault', vaultAddress: ACCOUNT, chainId: 63 }, isVault: true, submit }
    submit.mockResolvedValue({ kind: 'proposed' })
    const on = renderHook(() => useHashPerpTrade(63))
    expect(on.result.current.owner).toBe(ACCOUNT)
    expect((await run(on.result)).status).toBe('proposed')

    active.current = { identity: { mode: 'vault', vaultAddress: ACCOUNT, chainId: 137 }, isVault: true, submit }
    const off = renderHook(() => useHashPerpTrade(63))
    expect(off.result.current.writeRail.kind).toBe('unavailable')
  })

  it('does not offer the vault rail to a session with no signer', async () => {
    // A passkey session operating a vault: a proposal needs an owner's signature, and offering
    // the rail anyway would fail after the tap.
    wallet.current = { ...wallet.current, loginMethod: 'passkey', signer: null }
    active.current = { identity: { mode: 'vault', vaultAddress: ACCOUNT, chainId: 63 }, isVault: true, submit }
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(result.current.writeRail).toMatchObject({ kind: 'unavailable' })
    expect(result.current.writeRail.reason).toMatch(/needs a wallet that can sign there/)
    await expect(run(result)).rejects.toThrow(/needs a wallet that can sign there/)
    expect(submit).not.toHaveBeenCalled()
  })

  it('names the chain and gas limit for a recovered account', async () => {
    active.current = { identity: { mode: 'legacy', address: OWNER }, isLegacy: true, submit }
    submit.mockResolvedValue({ kind: 'sent', txHash: '0xabc' })
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(await run(result)).toEqual({ status: 'submitted', txHash: '0xabc' })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ chainId: 63, gas: gasLimit(100_000n) }))
  })

  it('refuses a call that would revert before any confirmation', async () => {
    estimateGas.mockRejectedValue({ code: 3, shortMessage: 'execution reverted' })
    const { result } = renderHook(() => useHashPerpTrade(63))
    await expect(run(result)).rejects.toThrow('execution reverted')
    expect(sendTransaction).not.toHaveBeenCalled()
  })

  it('reports a broadcast whose confirmation could not be read as submitted', async () => {
    wait.mockRejectedValue(new Error('rpc timeout'))
    const { result } = renderHook(() => useHashPerpTrade(63))
    expect(await run(result)).toEqual({ status: 'submitted', txHash: '0xsent' })
  })

  it('words a cancelled confirmation plainly', async () => {
    sendTransaction.mockRejectedValue({ code: 'ACTION_REJECTED' })
    const { result } = renderHook(() => useHashPerpTrade(63))
    await expect(run(result)).rejects.toThrow('The confirmation was cancelled. Nothing was moved.')
  })
})

describe('useHashPerpTrade — an incomplete outcome (spec 126)', () => {
  it('is thrown, never reported as submitted', async () => {
    wait.mockRejectedValue(Object.assign(new Error('could not tell'), { code: 'OUTCOME_UNRESOLVED' }))
    const { result } = renderHook(() => useHashPerpTrade(63))
    await expect(run(result)).rejects.toMatchObject({ code: 'OUTCOME_UNRESOLVED' })
  })
})
