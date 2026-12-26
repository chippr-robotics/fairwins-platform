/**
 * Spec 061 T013/T025 — useBitcoinWallet orchestration hook:
 * availability matrix (contracts/key-derivation-btc.md), unlock → discovery →
 * balances, the send pipeline (locks + pending tracking), degraded states,
 * and relock on account switch. No real WebAuthn: resolveMasterSeed, the
 * gateway client, and persistence are injected.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

let walletState
vi.mock('../useWalletManagement', () => ({
  useWallet: () => walletState,
}))

import { useBitcoinWallet, __resetBitcoinWalletForTests } from '../useBitcoinWallet'
import { rememberCredential } from '../../lib/passkey/credentials'
import { addressAt } from '../../lib/bitcoin/derivation'
import { ledgerStore } from '../../lib/bitcoin/wallet'
import { ARRIVAL_GRACE_MS, pendingSendStore } from '../../lib/bitcoin/pendingSends'
import { announceSeedChange } from '../../lib/passkey/seedChange'

const ACCOUNT = '0x00000000000000000000000000000000000A11CE'
const OTHER_ACCOUNT = '0x0000000000000000000000000000000000000B0b'
const SEED = new Uint8Array(32).fill(7)
const NET = 'bitcoin-testnet' // chainId 80002 (Amoy) is a testnet → testnet4

// Deterministic fixture addresses from the real derivation lib.
const SEGWIT_0 = addressAt(SEED, { network: NET, type: 'segwit', index: 0 })
const TAPROOT_DEST = addressAt(SEED, { network: NET, type: 'taproot', index: 9 })

const FUNDING_TXID = 'ab'.repeat(32)
const BROADCAST_TXID = 'cd'.repeat(32)

function memoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  }
}

function makeGateway({
  utxosByAddress = {},
  stamps = { ok: true, degraded: false, stamps: [] },
  failLookup = false,
} = {}) {
  const state = { confirmed: false }
  return {
    state,
    lookupAddresses: vi.fn(async (networkId, addresses) => {
      if (failLookup) return { ok: false, error: 'upstream_unavailable', stale: true }
      return {
        ok: true,
        tipHeight: 100,
        results: addresses.map((address) => ({
          address,
          confirmedSats: (utxosByAddress[address] ?? []).reduce((s, u) => s + u.valueSats, 0),
          pendingSats: 0,
          utxos: utxosByAddress[address] ?? [],
        })),
      }
    }),
    getStamps: vi.fn(async () => stamps),
    getFees: vi.fn(async () => ({
      ok: true,
      rates: { fast: 20, normal: 10, slow: 2 },
      tipHeight: 100,
    })),
    broadcast: vi.fn(async () => ({ ok: true, txid: BROADCAST_TXID })),
    getTxStatus: vi.fn(async (networkId, txid) => ({
      ok: true,
      found: true,
      txid,
      confirmed: state.confirmed,
      confirmations: state.confirmed ? 1 : 0,
    })),
  }
}

function fundedGateway(overrides = {}) {
  return makeGateway({
    utxosByAddress: {
      [SEGWIT_0]: [{ txid: FUNDING_TXID, vout: 0, valueSats: 100_000, confirmations: 3 }],
    },
    ...overrides,
  })
}

function passkeySession({ address = ACCOUNT, ...rest } = {}) {
  // Not a parameter default: `prfCapable: undefined` is a case under test, and a default replaces it.
  const prfCapable = 'prfCapable' in rest ? rest.prfCapable : true
  walletState = { address, isConnected: true, loginMethod: 'passkey', chainId: 80002 }
  rememberCredential({ credentialId: 'cred-1', address, publicKey: { x: '0x1', y: '0x2' }, prfCapable })
}

function makeDeps(gateway) {
  return {
    gateway,
    store: ledgerStore(memoryStorage()),
    resolveSeed: vi.fn(async () => SEED.slice()),
    pollIntervalMs: 5,
    pollMaxMs: 2_000,
  }
}

async function unlockHook(deps) {
  const rendered = renderHook(() => useBitcoinWallet(deps))
  await act(async () => {
    const res = await rendered.result.current.unlock()
    expect(res.ok).toBe(true)
  })
  return rendered
}

beforeEach(() => {
  localStorage.clear()
  __resetBitcoinWalletForTests()
})

describe('availability matrix (FR-020 / key-derivation contract)', () => {
  it('is unavailable with an honest reason when disconnected', () => {
    walletState = { address: null, isConnected: false, loginMethod: null, chainId: 80002 }
    const { result } = renderHook(() => useBitcoinWallet(makeDeps(makeGateway())))
    expect(result.current.status).toBe('unavailable')
    expect(result.current.reason).toMatch(/connect/i)
  })

  it('is unavailable for a non-passkey (injected/WalletConnect) login', () => {
    walletState = { address: ACCOUNT, isConnected: true, loginMethod: 'injected', chainId: 80002 }
    const { result } = renderHook(() => useBitcoinWallet(makeDeps(makeGateway())))
    expect(result.current.status).toBe('unavailable')
    expect(result.current.reason).toMatch(/passkey/i)
  })

  it('is unavailable on a non-PRF authenticator, with the PRF reason', () => {
    passkeySession({ prfCapable: false })
    const { result } = renderHook(() => useBitcoinWallet(makeDeps(makeGateway())))
    expect(result.current.status).toBe('unavailable')
    expect(result.current.reason).toMatch(/PRF/i)
  })

  // B-041: sign-in on a second device never learns whether the passkey can derive keys.
  it('a passkey nobody has asked about is locked, and the gate’s own reason reaches the member', async () => {
    passkeySession({ prfCapable: undefined })
    const resolveSeed = vi.fn(async () => { throw new Error('restore it under Recovery') })
    const { result } = renderHook(() => useBitcoinWallet({ ...makeDeps(makeGateway()), resolveSeed }))
    expect(result.current.status).toBe('locked')
    let res
    await act(async () => { res = await result.current.unlock() })
    expect(res).toMatchObject({ ok: false, message: 'restore it under Recovery' })
    expect(result.current.status).toBe('locked')
  })

  it('an unlocked wallet is dropped when this browser starts using another seed (B-041)', async () => {
    passkeySession()
    const { result } = await unlockHook(makeDeps(fundedGateway()))
    expect(result.current.status).toBe('ready')
    act(() => announceSeedChange())
    expect(result.current.status).toBe('locked')
    expect(result.current.balances.confirmedSats).toBe(0)
  })

  it('an unreadable ledger stops the unlock, says so, and is left alone', async () => {
    passkeySession()
    localStorage.setItem('fairwins.bitcoin.ledger.v1', '{broken')
    const { result } = renderHook(() => useBitcoinWallet({ ...makeDeps(makeGateway()), store: ledgerStore() }))
    let res
    await act(async () => { res = await result.current.unlock() })
    expect(res).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read/i) })
    act(() => result.current.receive.setPreferredType('taproot'))
    expect(localStorage.getItem('fairwins.bitcoin.ledger.v1')).toBe('{broken')
  })

  it('a different seed opens its own wallet, not the addresses the last one issued', async () => {
    passkeySession()
    const deps = makeDeps(makeGateway())
    const first = await unlockHook(deps)
    let one
    act(() => { one = first.result.current.receive.nextReceiveAddress('segwit') })
    first.unmount()
    __resetBitcoinWalletForTests()

    const other = new Uint8Array(32).fill(8)
    const second = await unlockHook({ ...deps, resolveSeed: async () => other.slice() })
    let two
    act(() => { two = second.result.current.receive.nextReceiveAddress('segwit') })
    expect(one.address).toBe(SEGWIT_0)
    expect(two.address).toBe(addressAt(other, { network: NET, type: 'segwit', index: 0 }))
  })

  it('is unavailable when the gateway is unconfigured (capability off)', () => {
    passkeySession()
    const gateway = { ...makeGateway(), baseUrl: '' }
    const { result } = renderHook(() => useBitcoinWallet(makeDeps(gateway)))
    expect(result.current.status).toBe('unavailable')
    expect(result.current.reason).toMatch(/not configured/i)
  })

  it('is locked (not unavailable) for a PRF-capable passkey before unlock', () => {
    passkeySession()
    const { result } = renderHook(() => useBitcoinWallet(makeDeps(makeGateway())))
    expect(result.current.status).toBe('locked')
    expect(result.current.networkId).toBe(NET)
  })
})

describe('unlock → discovery → balances', () => {
  it('resolves the seed once, discovers funded addresses, and populates balances', async () => {
    passkeySession()
    const gateway = fundedGateway()
    const deps = makeDeps(gateway)
    const { result } = await unlockHook(deps)

    expect(deps.resolveSeed).toHaveBeenCalledTimes(1)
    expect(deps.resolveSeed).toHaveBeenCalledWith({ account: ACCOUNT, credentialId: 'cred-1' })
    await waitFor(() => expect(result.current.status).toBe('ready'))
    await waitFor(() => expect(result.current.balances.confirmedSats).toBe(100_000))
    expect(result.current.balances.spendableSats).toBe(100_000)
    expect(result.current.balances.protectedSats).toBe(0)
    expect(result.current.stampsDegraded).toBe(false)

    // Discovery rebuilt the issued-address ledger from chain state (FR-003).
    const issued = deps.store.get(ACCOUNT, NET).issued
    expect(issued.map((a) => a.address)).toContain(SEGWIT_0)
  })

  it('marks state stale (never zero-with-confidence) when the gateway is unreachable', async () => {
    passkeySession()
    const deps = makeDeps(makeGateway({ failLookup: true }))
    const { result } = await unlockHook(deps)
    await waitFor(() => expect(result.current.stale).toBe(true))
    expect(result.current.status).toBe('ready')
  })

  it('fails safe when stamps recognition is degraded: all coins protected, none spendable', async () => {
    passkeySession()
    const deps = makeDeps(fundedGateway({ stamps: { ok: true, degraded: true, stamps: [] } }))
    const { result } = await unlockHook(deps)
    await waitFor(() => expect(result.current.stampsDegraded).toBe(true))
    expect(result.current.balances.protectedSats).toBe(100_000)
    expect(result.current.balances.spendableSats).toBe(0)
  })

  it('issues fresh, never-repeating receive addresses and formats BIP-21', async () => {
    passkeySession()
    const deps = makeDeps(fundedGateway())
    const { result } = await unlockHook(deps)
    await waitFor(() => expect(result.current.status).toBe('ready'))

    let a
    let b
    act(() => {
      a = result.current.receive.nextReceiveAddress('segwit')
    })
    act(() => {
      b = result.current.receive.nextReceiveAddress('segwit')
    })
    expect(a.address).not.toBe(b.address)
    expect(b.index).toBeGreaterThan(a.index)
    expect(result.current.receive.current.address).toBe(b.address)
    expect(result.current.receive.uri).toBe(`bitcoin:${b.address}`)
  })
})

describe('send pipeline (FR-011…FR-014)', () => {
  async function readySend() {
    passkeySession()
    const gateway = fundedGateway()
    const deps = makeDeps(gateway)
    const rendered = await unlockHook(deps)
    await waitFor(() => expect(rendered.result.current.balances.spendableSats).toBe(100_000))
    await act(async () => {
      const q = await rendered.result.current.send.getFeeQuote()
      expect(q.ok).toBe(true)
    })
    return { ...rendered, gateway, deps }
  }

  it('prepares, signs, broadcasts, locks the coins, and tracks the pending tx to confirmation', async () => {
    const { result, gateway } = await readySend()

    const prep = result.current.send.prepare({
      destination: TAPROOT_DEST,
      amountSats: 20_000,
      feeRate: result.current.send.feeQuote.rates.normal,
    })
    expect(prep.ok).toBe(true)
    expect(prep.plan.destinationType).toBe('p2tr')
    expect(prep.plan.feeSats).toBeGreaterThan(0)
    expect(prep.plan.changeSats).toBeGreaterThan(0)

    let res
    await act(async () => {
      res = await result.current.send.confirmAndSend(prep.plan)
    })
    expect(res.ok).toBe(true)
    expect(res.txid).toBe(BROADCAST_TXID)
    // The fee committed never exceeds the previewed estimate (FR-012).
    expect(res.feeSats).toBeLessThanOrEqual(prep.plan.feeSats)
    expect(gateway.broadcast).toHaveBeenCalledTimes(1)

    // Coins committed to the in-flight send are locked (FR-014)…
    expect(result.current.balances.spendableSats).toBe(0)
    // …and the activity entry is honestly pending, never final early (FR-009).
    expect(result.current.activity[0]).toMatchObject({
      txid: BROADCAST_TXID,
      direction: 'out',
      amountSats: 20_000,
      status: 'pending',
    })

    // Network confirms → polling flips the entry and releases the locks.
    gateway.state.confirmed = true
    await waitFor(() => expect(result.current.activity[0].status).toBe('confirmed'))
    await waitFor(() => expect(result.current.balances.spendableSats).toBe(100_000))
  })

  it('a send the network has lost sight of for ten minutes is not called pending, nor failed, and can come back', async () => {
    let clock = Date.now()
    const deps = { ...makeDeps(fundedGateway()), now: () => clock, pollMaxMs: Number.MAX_SAFE_INTEGER }
    const { gateway } = deps
    const answer = { found: true }
    gateway.getTxStatus.mockImplementation(async (_, txid) => ({ ok: true, txid, confirmed: false, ...answer }))
    const { result } = await unlockHook(deps)
    await waitFor(() => expect(result.current.balances.spendableSats).toBe(100_000))
    await act(async () => { await result.current.send.getFeeQuote() })
    const { plan } = result.current.send.prepare({ destination: TAPROOT_DEST, amountSats: 20_000, feeRate: 10 })
    await act(async () => { await result.current.send.confirmAndSend(plan) })
    const asked = async () => {
      const n = gateway.getTxStatus.mock.calls.length
      await waitFor(() => expect(gateway.getTxStatus.mock.calls.length).toBeGreaterThan(n + 2))
    }
    const status = () => result.current.activity[0].status

    answer.found = false
    await asked()
    clock += ARRIVAL_GRACE_MS - 1
    await asked()
    expect(status()).toBe('pending')
    expect(result.current.balances.spendableSats).toBe(0)
    clock += 1
    await waitFor(() => expect(status()).toBe('unknown'))
    await waitFor(() => expect(result.current.balances.spendableSats).toBe(100_000))

    // It comes back: a plan reviewed meanwhile is refused, and its coin cannot be planned again.
    const again = () => result.current.send.prepare({ destination: TAPROOT_DEST, amountSats: 30_000, feeRate: 20 })
    await act(async () => { await result.current.send.getFeeQuote() })
    const reviewed = again()
    expect(reviewed.ok).toBe(true)
    gateway.lookupAddresses.mockImplementation(() => new Promise(() => {})) // the refresh is not what locks it
    answer.found = true
    await waitFor(() => expect(status()).toBe('pending'))
    expect(again()).toMatchObject({ ok: false, error: 'insufficient_funds' })
    expect(result.current.balances.spendableSats).toBe(0)
    let res
    await act(async () => { res = await result.current.send.confirmAndSend(reviewed.plan) })
    expect(res).toEqual({ ok: false, error: 'coins_in_use' })
    expect(gateway.broadcast).toHaveBeenCalledTimes(1)
  })

  it('a send that is lost again does not free a coin that another send is using', async () => {
    let clock = Date.now()
    const { gateway, ...rest } = { ...makeDeps(fundedGateway()), now: () => clock, pollMaxMs: Number.MAX_SAFE_INTEGER }
    const found = { first: true, second: true }
    gateway.broadcast.mockResolvedValueOnce({ ok: true, txid: 'first' }).mockResolvedValueOnce({ ok: true, txid: 'second' })
    gateway.getTxStatus.mockImplementation(async (_, txid) => ({ ok: true, txid, confirmed: false, found: found[txid] }))
    const { result } = await unlockHook({ gateway, ...rest })
    const spendable = () => result.current.balances.spendableSats
    const status = (txid) => result.current.activity.find((e) => e.txid === txid).status
    const send = async () => {
      await waitFor(() => expect(spendable()).toBe(100_000))
      await act(async () => { await result.current.send.getFeeQuote() })
      const { plan } = result.current.send.prepare({ destination: TAPROOT_DEST, amountSats: 20_000, feeRate: 10 })
      await act(async () => { await result.current.send.confirmAndSend(plan) })
    }
    const lose = async () => {
      found.first = false
      const n = gateway.getTxStatus.mock.calls.length
      await waitFor(() => expect(gateway.getTxStatus.mock.calls.length).toBeGreaterThan(n + 4))
      clock += ARRIVAL_GRACE_MS
      await waitFor(() => expect(status('first')).toBe('unknown'))
    }
    await send()
    await lose()
    await send()
    found.first = true
    await waitFor(() => expect(status('first')).toBe('pending'))
    const looked = gateway.lookupAddresses.mock.calls.length
    await lose()
    await waitFor(() => expect(gateway.lookupAddresses.mock.calls.length).toBeGreaterThan(looked))
    await act(async () => { await result.current.refresh() })
    expect(spendable()).toBe(0)
  })

  it('goes on asking after half an hour, less often', async () => {
    let clock = Date.now()
    const deps = { ...makeDeps(fundedGateway()), now: () => clock, pollIntervalMs: 2, pollMaxMs: 10 }
    const { result } = await unlockHook(deps)
    await waitFor(() => expect(result.current.balances.spendableSats).toBe(100_000))
    await act(async () => { await result.current.send.getFeeQuote() })
    const { plan } = result.current.send.prepare({ destination: TAPROOT_DEST, amountSats: 20_000, feeRate: 10 })
    await act(async () => { await result.current.send.confirmAndSend(plan) })
    clock += 1_000
    const n = deps.gateway.getTxStatus.mock.calls.length
    await waitFor(() => expect(deps.gateway.getTxStatus.mock.calls.length).toBeGreaterThan(n + 2))
    deps.gateway.state.confirmed = true
    await waitFor(() => expect(result.current.activity[0].status).toBe('confirmed'))
  })

  it('a record that cannot be written stops no send', async () => {
    const { result, gateway } = await readySend()
    const { plan } = result.current.send.prepare({ destination: TAPROOT_DEST, amountSats: 20_000, feeRate: 10 })
    localStorage.setItem('fairwins.bitcoin.pendingSends.v1', '[null]')
    let res
    await act(async () => { res = await result.current.send.confirmAndSend(plan) })
    expect(res.ok).toBe(true)
    expect(gateway.broadcast).toHaveBeenCalledTimes(1)
  })

  // B-042: the record that outlives the page, and stops a key switch while a send is on its way.
  describe('the record of a send', () => {
    const recorded = () => pendingSendStore().list(ACCOUNT)
    const sendVia = async (broadcast) => {
      const ready = await readySend()
      const real = {}
      ready.gateway.broadcast.mockImplementation(async (networkId, raw) => {
        real.during = recorded()
        return broadcast(real.during[0]?.txid, networkId, raw)
      })
      const { plan } = ready.result.current.send.prepare({ destination: TAPROOT_DEST, amountSats: 20_000, feeRate: 10 })
      let res
      await act(async () => { res = await ready.result.current.send.confirmAndSend(plan) })
      return { ...ready, res, during: real.during }
    }

    it('a brief miss noted by a switch check is forgotten once the wallet sees the send', async () => {
      const { during } = await sendVia(async (txid) => ({ ok: true, txid }))
      pendingSendStore().setMissingSince(ACCOUNT, during[0].txid, 1)
      expect(recorded()[0].missingSince).toBe(1)
      await waitFor(() => expect(recorded()[0].missingSince).toBeUndefined())
      expect(recorded()).toHaveLength(1)
    })

    it('is written before the broadcast, and removed once it confirms', async () => {
      const { gateway, during } = await sendVia(async (txid) => ({ ok: true, txid }))
      expect(during).toEqual([expect.objectContaining({ networkId: NET, txid: expect.stringMatching(/^[0-9a-f]{64}$/) })])
      expect(recorded()).toHaveLength(1)
      gateway.state.confirmed = true
      await waitFor(() => expect(recorded()).toEqual([]))
    })

    it.each([
      ['a refusal clears it', { ok: false, error: 'broadcast_rejected', status: 400 }, 0],
      ['no answer keeps it: it may have arrived', { ok: false, error: 'timeout', stale: true }, 1],
      ['so does a server error', { ok: false, error: 'upstream_unavailable', stale: true }, 1],
    ])('%s', async (_, answer, left) => {
      const { res } = await sendVia(async () => answer)
      expect(res.ok).toBe(false)
      expect(recorded()).toHaveLength(left)
    })

    it('a switch during the broadcast keeps the send out of the wallet opened next', async () => {
      const { result, res } = await sendVia(async (txid) => {
        announceSeedChange()
        return { ok: true, txid }
      })
      expect(res.ok).toBe(true)
      expect(result.current.activity).toEqual([])
      expect(recorded()).toHaveLength(1)
    })
  })

  it('an unlock that began before a switch does not open the old wallet', async () => {
    passkeySession()
    const deps = makeDeps(fundedGateway())
    deps.resolveSeed.mockImplementationOnce(async () => {
      announceSeedChange()
      return SEED.slice()
    })
    const { result } = renderHook(() => useBitcoinWallet(deps))
    let res
    await act(async () => { res = await result.current.unlock() })
    expect(res.ok).toBe(false)
    expect(result.current.status).toBe('locked')
  })

  it('explains a shortfall instead of failing later', async () => {
    const { result } = await readySend()
    const prep = result.current.send.prepare({
      destination: TAPROOT_DEST,
      amountSats: 200_000, // > spendable
      feeRate: 10,
    })
    expect(prep.ok).toBe(false)
    expect(prep.error).toBe('insufficient_funds')
    expect(prep.shortfallSats).toBeGreaterThan(0)
  })

  it('rejects an invalid destination with the specific classifyAddress reason', async () => {
    const { result } = await readySend()
    const prep = result.current.send.prepare({
      destination: '0x00000000000000000000000000000000000A11CE',
      amountSats: 10_000,
      feeRate: 10,
    })
    expect(prep.ok).toBe(false)
    expect(prep.error).toBe('invalid_destination')
    expect(prep.reason).toBe('evm_address')
  })

  it('MAX sends everything spendable net of the fee, with no change output', async () => {
    const { result } = await readySend()
    const prep = result.current.send.prepare({
      destination: TAPROOT_DEST,
      amountSats: 'max',
      feeRate: 10,
    })
    expect(prep.ok).toBe(true)
    expect(prep.plan.isMax).toBe(true)
    expect(prep.plan.changeSats).toBe(0)
    expect(prep.plan.amountSats + prep.plan.feeSats).toBe(100_000)
  })

  it('refuses to send against a stale fee quote (forces a re-quote)', async () => {
    passkeySession()
    const clock = { t: 1_000_000_000 }
    const deps = { ...makeDeps(fundedGateway()), now: () => clock.t }
    const { result } = await unlockHook(deps)
    await waitFor(() => expect(result.current.balances.spendableSats).toBe(100_000))
    await act(async () => {
      const q = await result.current.send.getFeeQuote()
      expect(q.ok).toBe(true)
    })
    const prep = result.current.send.prepare({
      destination: TAPROOT_DEST,
      amountSats: 20_000,
      feeRate: 10,
    })
    expect(prep.ok).toBe(true)

    // Age the pinned quote past the 60s freshness window (FR-012).
    clock.t += 120_000
    let res
    await act(async () => {
      res = await result.current.send.confirmAndSend(prep.plan)
    })
    expect(res).toEqual({ ok: false, error: 'stale_fee_quote' })
  })
})

describe('relock semantics', () => {
  it('locks (and zeroes the session) when the account switches', async () => {
    passkeySession()
    const deps = makeDeps(fundedGateway())
    const { result, rerender } = await unlockHook(deps)
    await waitFor(() => expect(result.current.status).toBe('ready'))

    walletState = { ...walletState, address: OTHER_ACCOUNT }
    rerender()

    await waitFor(() => expect(result.current.status).not.toBe('ready'))
    expect(result.current.balances).toEqual({
      confirmedSats: 0,
      pendingSats: 0,
      protectedSats: 0,
      spendableSats: 0,
    })
    expect(result.current.activity).toEqual([])
    // A new unlock would need a fresh ceremony — the seed is gone.
    expect(result.current.status).toBe('unavailable') // no credential for OTHER_ACCOUNT
  })

  it('locks on disconnect', async () => {
    passkeySession()
    const deps = makeDeps(fundedGateway())
    const { result, rerender } = await unlockHook(deps)
    await waitFor(() => expect(result.current.status).toBe('ready'))

    walletState = { address: null, isConnected: false, loginMethod: null, chainId: 80002 }
    rerender()
    await waitFor(() => expect(result.current.status).toBe('unavailable'))
    expect(result.current.coins).toEqual([])
  })
})
