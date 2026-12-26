/** B-041: what a restored seed is compared with, and how each answer is told apart. */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ readContract: vi.fn(), readPointer: vi.fn(), fetchByCid: vi.fn(), available: true }))
vi.mock('../../chains/readContract', async (original) => ({ ...(await original()), readContract: h.readContract }))
vi.mock('../../backup/backupRegistry', () => ({ isBackupAvailable: () => h.available, readPointer: h.readPointer }))
vi.mock('../../../utils/ipfsService', () => ({ fetchByCid: h.fetchByCid }))

import { bytesToHex } from 'viem'
import { checkSeed, mayRegisterUnasked } from '../seedChecks'
import { checkSeedPhrase } from '../encryption'
import { keyRegistryChains } from '../seedEvidence'
import { seedToPhrase } from '../recoveryPhrase'
import { deriveKeyFromSeed, encryptBundle } from '../../backup/backupCrypto'
import { deriveKeyPairFromSeed } from '../../../utils/crypto/envelopeEncryption'

const ACCOUNT = '0x00000000000000000000000000000000000000aa'
const SEED = new Uint8Array(32).fill(7)
const OTHER = new Uint8Array(32).fill(8)
const keyHex = (seed) => bytesToHex(deriveKeyPairFromSeed(seed).publicKey)
const backupOf = (seed) => encryptBundle(deriveKeyFromSeed(seed), { a: 1 })

const run = async (opts) => {
  const out = await checkSeed({ account: ACCOUNT, seed: SEED, ...opts })
  return { keys: out.filter((c) => c.kind === 'registered-key'), backup: out.find((c) => c.kind === 'backup') }
}

beforeEach(() => {
  localStorage.clear()
  h.available = true
  h.readContract.mockReset().mockResolvedValue('0x')
  h.readPointer.mockReset().mockResolvedValue('')
  h.fetchByCid.mockReset()
})

describe('mayRegisterUnasked', () => {
  const ask = (over) =>
    mayRegisterUnasked({ account: ACCOUNT, publicKey: deriveKeyPairFromSeed(SEED).publicKey, chainId: keyRegistryChains()[0].id, ...over })
  const down = () => { throw new Error('rpc down') }

  it('there is more than one shipped network with a registry, or the rest proves nothing', () => {
    expect(keyRegistryChains().length).toBeGreaterThan(1)
  })

  it.each([
    ['none anywhere', () => '0x', false, { ok: true }],
    ['the same key', () => keyHex(SEED), false, { ok: true }],
    ['a different key', () => keyHex(OTHER), false, { ok: false, why: 'differs' }],
    ['a different key, new account', () => keyHex(OTHER), true, { ok: false, why: 'differs' }],
    ['no answer', down, false, { ok: false, why: 'unreadable' }],
    ['no answer, new account', down, true, { ok: true }],
  ])('%s', async (_, answer, fresh, expected) => {
    h.readContract.mockImplementation(async () => answer())
    const out = await ask({ fresh })
    expect(out).toMatchObject(expected)
    if (!out.ok) expect(out.networks).toBeTruthy()
    // The network it is for was read by the caller already.
    expect(h.readContract).toHaveBeenCalledTimes(keyRegistryChains().length - 1)
  })

  it('a network that never answers is unreadable, in time', async () => {
    h.readContract.mockImplementation(() => new Promise(() => {}))
    expect(await ask({ deadlineMs: 5 })).toMatchObject({ ok: false, why: 'unreadable' })
  })
})

describe('checkSeed', () => {
  it.each([
    ['match', () => keyHex(SEED)],
    ['differs', () => keyHex(OTHER)],
    ['none', () => '0x'],
    ['unreadable', () => '0x1234'],
    ['unreadable', () => { throw new Error('rpc down') }],
  ])('registered key: %s, on every chain with a registry', async (state, answer) => {
    h.readContract.mockImplementation(async () => answer())
    const { keys } = await run()
    expect(keys).toHaveLength(keyRegistryChains().length)
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      expect(key.state).toBe(state)
      expect(key.network).toBeTruthy()
    }
  })

  it.each([
    ['match', async () => backupOf(SEED)],
    ['differs', async () => backupOf(OTHER)],
    ['unreadable', async () => ({ some: 'gateway error page' })],
    ['unreadable', async () => { throw new Error('gateway down') }],
  ])('backup: %s', async (state, fetch) => {
    h.readPointer.mockResolvedValue('bafy')
    h.fetchByCid.mockImplementation(fetch)
    expect((await run()).backup.state).toBe(state)
  })

  it('backup: an unread pointer is not "no backup"', async () => {
    expect((await run()).backup.state).toBe('none')
    h.readPointer.mockResolvedValue(null)
    expect((await run()).backup.state).toBe('unreadable')
    h.available = false
    expect((await run()).backup).toBeUndefined()
  })

  it('an answer that never comes is unreadable, and does not hold up the rest', async () => {
    h.readPointer.mockReturnValue(new Promise(() => {}))
    h.readContract.mockResolvedValue(keyHex(SEED))
    const { keys, backup } = await run({ deadlineMs: 20 })
    expect(backup.state).toBe('unreadable')
    expect(keys[0].state).toBe('match')
  })

  it('checkSeedPhrase saves nothing, and reads nothing for a wrong phrase', async () => {
    const phrase = seedToPhrase({ account: ACCOUNT, seed: SEED }).join(' ')
    await expect(checkSeedPhrase({ account: ACCOUNT, phrase: `${phrase} zoo` })).rejects.toMatchObject({ code: 'word-count' })
    expect(h.readContract).not.toHaveBeenCalled()
    expect((await checkSeedPhrase({ account: ACCOUNT, phrase })).length).toBeGreaterThan(1)
    expect(localStorage.length).toBe(0)
  })
})
