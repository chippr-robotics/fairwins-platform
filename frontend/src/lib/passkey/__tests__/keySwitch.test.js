/**
 * B-042: switching between the keys saved for one passkey. The property under test is the one of a
 * restore: whatever happens on the way, every seed this browser held still opens afterwards.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
const offered = vi.hoisted(() => ({ bitcoin: true }))
vi.mock('../../../config/tenant', async (original) => {
  const actual = await original()
  return { ...actual, isFeatureEnabled: (id) => (id === 'bitcoin' ? offered.bitcoin : actual.isFeatureEnabled(id)) }
})

import { ensurePasskeyEncryptionKeys } from '../encryption'
import { applyKeySwitch, prepareKeySwitch } from '../keySwitch'
import {
  blobStore,
  heldSeedStore,
  holdsOnlyCopy,
  initMasterSeed,
  listSavedKeys,
  restoreMasterSeed,
  revokeController,
  unwrapMasterSeed,
  unwrapSavedSeeds,
  wrapForController,
} from '../prfKeys'
import { seedId } from '../seedId'
import { onSeedChange } from '../seedChange'
import { pendingSendStore } from '../../bitcoin/pendingSends'

const ACCOUNT = '0x00000000000000000000000000000000000000aa'
const CRED = 'cred-A'
const BLOBS = 'fairwins.passkey.wrappedSeeds.v1'
const HELD = 'fairwins.passkey.heldSeeds.v1'
const S1 = new Uint8Array(32).fill(1)
const S2 = new Uint8Array(32).fill(2)

const assertion = (byte = 5) => vi.fn(async () => ({ prfOutput: new Uint8Array(32).fill(byte) }))
const deps = (over = {}) => ({
  getAssertion: assertion(),
  checkSeed: vi.fn(async () => [{ kind: 'backup', state: 'none' }]),
  gateway: { getTxStatus: vi.fn() },
  ...over,
})
const at = { account: ACCOUNT, credentialId: CRED }
const prepare = (d = deps(), ref = seedId(S2)) => prepareKeySwitch({ ...at, ref, deps: d })
const switchTo = async (seed, d = deps()) => applyKeySwitch({ plan: (await prepare(d, seedId(seed))).plan, deps: d })
const inUse = () => unwrapMasterSeed({ ...at, deps: deps() })
const everySeed = async () => {
  const { seed, others } = await unwrapSavedSeeds({ ...at, deps: deps() })
  return [seed, ...others].map((s) => s[0]).sort()
}
const snapshot = () => ({ ...localStorage })
const edit = (key, change) => {
  const all = JSON.parse(localStorage.getItem(key))
  change(all[`${ACCOUNT}:${CRED}`])
  localStorage.setItem(key, JSON.stringify(all))
}

// S1 in use, S2 saved beside it.
beforeEach(async () => {
  offered.bitcoin = true
  // Whatever this shell sets, a test that wants a Bitcoin gateway says so.
  vi.stubEnv('VITE_BITCOIN_GATEWAY_URL', '')
  vi.stubEnv('VITE_RELAYER_URL', '')
  localStorage.clear()
  await wrapForController({ ...at, seed: S1, deps: deps() })
  await restoreMasterSeed({ ...at, seed: S2, deps: deps() })
})

afterEach(() => vi.unstubAllEnvs())

describe('switching', () => {
  it('uses the chosen key, keeps both saved, and asks for the passkey once', async () => {
    const changed = vi.fn()
    const stop = onSeedChange(changed)
    const d = deps()
    const { plan } = await prepare(d)
    expect(await inUse()).toEqual(S1)
    expect(changed).not.toHaveBeenCalled()
    await applyKeySwitch({ plan, deps: d })
    stop()
    expect(d.getAssertion).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(await inUse()).toEqual(S2)
    expect(await everySeed()).toEqual([1, 2])
    expect(heldSeedStore().list(ACCOUNT, CRED).map((e) => e.seedId)).toEqual([seedId(S2), seedId(S1)])
  })

  it('back and forth never grows the list past one entry per key', async () => {
    for (const seed of [S2, S1, S2, S1]) await switchTo(seed)
    expect(await inUse()).toEqual(S1)
    expect(heldSeedStore().list(ACCOUNT, CRED)).toHaveLength(2)
    expect(listSavedKeys(at)).toMatchObject({ inUse: { seedId: seedId(S1) }, saved: [{ seedId: seedId(S2) }] })
  })

  it('checks both keys, each with its own seed, and wipes both afterwards', async () => {
    const seen = []
    const checkSeed = vi.fn(async ({ seed }) => {
      seen.push(seed)
      return [{ kind: 'backup', state: seed[0] === 1 ? 'match' : 'differs' }]
    })
    const out = await prepare(deps({ checkSeed }))
    expect(out.current).toEqual({ seedId: seedId(S1), checks: [{ kind: 'backup', state: 'match' }] })
    expect(out.chosen).toEqual({ seedId: seedId(S2), checks: [{ kind: 'backup', state: 'differs' }] })
    expect(seen).toHaveLength(2)
    for (const seed of seen) expect(seed).toEqual(new Uint8Array(32))
  })

  it('stores neither seed in the clear, and the plan that waits for the member holds none', async () => {
    const { plan } = await prepare()
    await applyKeySwitch({ plan, deps: deps() })
    const text = JSON.stringify(plan) + JSON.stringify(snapshot())
    for (const seed of [S1, S2]) {
      expect(text).not.toContain(btoa(String.fromCharCode(...seed)))
      expect(text).not.toContain(String(seed[0]).padStart(2, '0').repeat(32))
    }
  })

  it('refuses when another tab changed the key while the member was reading', async () => {
    const { plan } = await prepare()
    await switchTo(S2)
    const before = snapshot()
    await expect(applyKeySwitch({ plan, deps: deps() })).rejects.toMatchObject({ code: 'changed' })
    expect(snapshot()).toEqual(before)
  })

  it('a key that is gone from the list, or already in use, changes nothing', async () => {
    const d = deps()
    await expect(prepare(d, 'nope')).rejects.toMatchObject({ code: 'gone' })
    expect(d.getAssertion).not.toHaveBeenCalled()
    await inUse() // opened once, so that nothing is left to note about it
    edit(HELD, (list) => list.push({ ...blobStore().get(ACCOUNT, CRED) }))
    edit(HELD, (list) => delete list.at(-1).seedId)
    await unwrapSavedSeeds({ ...at, deps: deps() })
    const before = snapshot()
    await expect(prepare(deps(), blobStore().get(ACCOUNT, CRED).ct)).rejects.toMatchObject({ code: 'already-in-use' })
    expect(snapshot()).toEqual(before)
  })
})

describe('a stop at any write leaves an extra copy, never one fewer', () => {
  /** localStorage whose write number `n` fails: it throws, or the browser drops it without a word. */
  const failing = (n, how) => {
    let writes = 0
    return {
      getItem: (k) => localStorage.getItem(k),
      setItem: (k, v) => {
        writes += 1
        if (writes !== n) return localStorage.setItem(k, v)
        if (how === 'throws') throw new Error('QuotaExceededError')
      },
    }
  }

  it.each([[1, 'throws'], [1, 'dropped'], [2, 'throws'], [2, 'dropped']])('write %i %s', async (n, how) => {
    const { plan } = await prepare()
    const storage = failing(n, how)
    const d = deps({ store: blobStore(storage), held: heldSeedStore(storage) })
    await expect(applyKeySwitch({ plan, deps: d })).rejects.toMatchObject({ code: 'not-saved' })
    expect(await inUse()).toEqual(S1)
    expect(await everySeed()).toEqual([1, 2])
  })

  it('the old key is saved before the new one is written', async () => {
    const { plan } = await prepare()
    const order = []
    const storage = {
      getItem: (k) => localStorage.getItem(k),
      setItem: (k, v) => {
        order.push(k)
        localStorage.setItem(k, v)
      },
    }
    await applyKeySwitch({ plan, deps: deps({ store: blobStore(storage), held: heldSeedStore(storage) }) })
    expect(order.slice(0, 2)).toEqual([HELD, BLOBS])
  })

  it('a write that may have landed still makes everyone drop their keys', async () => {
    const changed = vi.fn()
    const stop = onSeedChange(changed)
    const { plan } = await prepare()
    const storage = failing(2, 'throws')
    const d = deps({ store: blobStore(storage), held: heldSeedStore(storage) })
    await expect(applyKeySwitch({ plan, deps: d })).rejects.toThrow()
    stop()
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

describe('a copy that no longer opens', () => {
  const breakIt = (blob) => {
    blob.ct = btoa('damaged beyond any key, but still here')
  }

  it('in use: its ciphertext moves to the list unopened, and the chosen key takes over', async () => {
    edit(BLOBS, breakIt)
    const { ct } = blobStore().get(ACCOUNT, CRED)
    const out = await prepare()
    expect(out).toMatchObject({ current: null, currentUnopened: true })
    await applyKeySwitch({ plan: out.plan, deps: deps() })
    expect(await inUse()).toEqual(S2)
    expect(heldSeedStore().list(ACCOUNT, CRED).at(-1)).toMatchObject({ ct, seedId: null, source: 'unopened' })
  })

  it('entries without a seedId are told apart by their ciphertext', () => {
    const held = heldSeedStore()
    const entry = (ct) => ({ v: 1, iv: 'x', ct, seedId: null })
    expect([entry('a'), entry('b'), entry('a')].map((e) => held.append(ACCOUNT, CRED, e))).toEqual([true, true, false])
    expect(listSavedKeys(at).saved.map((k) => k.ref)).toEqual([seedId(S2), 'a', 'b'])
  })

  it('chosen: refused, and nothing at all is changed', async () => {
    edit(HELD, (list) => breakIt(list[0]))
    await prepare().catch(() => {}) // the first refusal notes that it is no longer proven
    edit(BLOBS, (blob) => delete blob.seedId) // naming the copy in use would be a change too
    const before = snapshot()
    await expect(prepare()).rejects.toMatchObject({ code: 'cannot-open' })
    expect(snapshot()).toEqual(before)
  })

  it('a damaged saved copy does not keep a good one from its phrase out', async () => {
    edit(HELD, (list) => breakIt(list[0]))
    expect((await restoreMasterSeed({ ...at, seed: S2, deps: deps() })).outcome).toBe('held')
    await switchTo(S2)
    expect(await inUse()).toEqual(S2)
  })

  it('the reference of an unnamed copy still works after a check has named it', async () => {
    edit(HELD, (list) => (list[0].seedId = null))
    const ref = listSavedKeys(at).saved[0].ref
    await prepare(deps(), ref)
    expect((await prepare(deps(), ref)).chosen.seedId).toBe(seedId(S2))
  })

  it('an unnamed copy that opens after all gets its name when it is chosen', async () => {
    edit(HELD, (list) => (list[0].seedId = null))
    const ref = listSavedKeys(at).saved[0].ref
    const { plan } = await prepare(deps(), ref)
    await applyKeySwitch({ plan, deps: deps() })
    expect(await inUse()).toEqual(S2)
    expect(heldSeedStore().list(ACCOUNT, CRED).map((e) => e.seedId)).toEqual([seedId(S2), seedId(S1)])
  })
})

describe('a Bitcoin send recorded here, in a build without the Bitcoin feature', () => {
  const NOT_CONFIRMED = 'A Bitcoin send has not confirmed. It can still go through. You will not see it while the other key is in use; do not send it again.'
  it.each([['not confirmed', { ok: true, found: true, confirmed: false }], ['not readable', { ok: false }]])('%s, and no gateway: it stops nothing and nobody is asked', async (_what, status) => {
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: 'a'.repeat(64) })
    const d = deps({ gateway: { getTxStatus: vi.fn(async () => status) } })
    await expect(prepare(d), 'with Bitcoin it does').rejects.toThrow(/Bitcoin send/)
    d.gateway.getTxStatus.mockClear()
    offered.bitcoin = false
    await applyKeySwitch({ plan: (await prepare(d)).plan, deps: d })
    expect(await inUse()).toEqual(S2)
    expect(d.gateway.getTxStatus).not.toHaveBeenCalled()
    expect(pendingSendStore().list(ACCOUNT), 'the record is kept').toHaveLength(1)
  })

  // The wallet works wherever a gateway is configured, whatever the tenant's feature says.
  it.each([
    ['the feature, no gateway', true, null],
    ['a Bitcoin gateway only', false, 'VITE_BITCOIN_GATEWAY_URL'],
    ['the shared gateway only', false, 'VITE_RELAYER_URL'],
  ])('with %s it stops both steps', async (_what, feature, variable) => {
    const d = deps({ gateway: { getTxStatus: vi.fn(async () => ({ ok: true, found: true, confirmed: false })) } })
    const { plan } = await prepare(d)
    offered.bitcoin = feature
    if (variable) vi.stubEnv(variable, 'https://gateway.example')
    const txid = 'a'.repeat(64)
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid })
    const refusal = { code: 'bitcoin-pending', message: NOT_CONFIRMED, sends: [txid] }
    await expect(prepare(d)).rejects.toMatchObject(refusal)
    await expect(applyKeySwitch({ plan, deps: d })).rejects.toMatchObject(refusal)
    expect(d.gateway.getTxStatus).toHaveBeenCalledWith('bitcoin', txid)
    expect(await inUse()).toEqual(S1)
  })
})

describe('a pending Bitcoin send', () => {
  const TXID = 'ab'.repeat(32)
  const gateway = (answer) => ({ getTxStatus: vi.fn(async () => answer) })
  const found = { ok: true, found: true, confirmed: false }

  it.each([
    ['bitcoin-pending', found],
    ['bitcoin-unreadable', { ok: false, error: 'timeout' }],
  ])('%s: refused before the passkey is asked for', async (code, answer) => {
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: TXID })
    const d = deps({ gateway: gateway(answer) })
    const before = snapshot()
    await expect(prepare(d)).rejects.toMatchObject({ code, sends: [TXID] })
    expect(d.getAssertion).not.toHaveBeenCalled()
    expect(snapshot()).toEqual(before)
  })

  it('one started while the member was reading stops the switch', async () => {
    const { plan } = await prepare()
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: TXID })
    await expect(applyKeySwitch({ plan, deps: deps({ gateway: gateway(found) }) })).rejects.toMatchObject({ code: 'bitcoin-pending' })
    expect(await inUse()).toEqual(S1)
  })

  it('one started in another tab while the network was being asked stops it too', async () => {
    const { plan } = await prepare()
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: TXID })
    const getTxStatus = vi.fn(async () => {
      pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: 'cd'.repeat(32) })
      return { ok: true, found: true, confirmed: true }
    })
    await expect(applyKeySwitch({ plan, deps: deps({ gateway: { getTxStatus } }) })).rejects.toMatchObject({ code: 'bitcoin-pending' })
    expect(await inUse()).toEqual(S1)
  })

  it.each([
    ['pending', found],
    ['unreadable', { ok: false, error: 'timeout' }],
  ])('"Switch anyway" goes on past the %s send the member read about, and keeps its record', async (_, answer) => {
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: TXID })
    const d = deps({ gateway: gateway(answer) })
    const { sends } = await prepare(d).catch((err) => err)
    const { plan } = await prepareKeySwitch({ ...at, ref: seedId(S2), acceptedSends: sends, deps: d })
    await expect(applyKeySwitch({ plan, deps: d })).rejects.toMatchObject({ sends }) // both steps ask
    await applyKeySwitch({ plan, acceptedSends: sends, deps: d })
    expect(await inUse()).toEqual(S2)
    expect(pendingSendStore().list(ACCOUNT)).toHaveLength(1)
  })

  it('consent does not cover a send that appeared later', async () => {
    const later = 'cd'.repeat(32)
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: TXID })
    const d = deps({ gateway: gateway(found) })
    const { plan } = await prepareKeySwitch({ ...at, ref: seedId(S2), acceptedSends: [TXID], deps: d })
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: later })
    const err = await applyKeySwitch({ plan, acceptedSends: [TXID], deps: d }).catch((e) => e)
    expect(err.sends).toEqual([TXID, later])
    expect(await inUse()).toEqual(S1)
  })

  it('one that confirmed does not', async () => {
    pendingSendStore().add(ACCOUNT, { networkId: 'bitcoin', txid: TXID })
    await switchTo(S2, deps({ gateway: gateway({ ok: true, found: true, confirmed: true }) }))
    expect(await inUse()).toEqual(S2)
  })
})

// The reason a held copy may count as a spare: it can be used once the other passkey is gone.
describe('a saved copy as a spare', () => {
  const removeB = () => revokeController({ account: ACCOUNT, credentialId: 'cred-B', remaining: [CRED], deps: {} })

  it('after the other passkey is removed, the remaining one switches to its saved copy and opens it', async () => {
    const seed = await initMasterSeed({ account: ACCOUNT, credentialId: 'cred-B', deps: deps({ getAssertion: assertion(9) }) })
    expect(removeB()).toBe(false)
    await restoreMasterSeed({ ...at, seed, deps: deps() })
    expect(await inUse()).toEqual(S1)
    expect(removeB()).toBe(true) // read back and opened when it was saved
    expect(blobStore().get(ACCOUNT, 'cred-B')).toBe(null)
    await switchTo(seed)
    expect(await inUse()).toEqual(seed)
  })

  it('one that names no seed is never a spare', async () => {
    await wrapForController({ account: ACCOUNT, credentialId: 'cred-B', seed: S2, deps: deps() })
    const only = () => holdsOnlyCopy({ account: ACCOUNT, credentialId: 'cred-B', remaining: [CRED] })
    await everySeed()
    expect(only()).toBe(false)
    edit(HELD, (list) => (list[0].seedId = null))
    expect(only()).toBe(true)
  })

  // A name says what was put in. Only opening it shows that the passkey can still get it out.
  it.each([
    ['in use', S1, () => edit(BLOBS, (blob) => (blob.ct = btoa('damaged')))],
    ['saved', S2, () => edit(HELD, (list) => (list[0].ct = btoa('damaged')))],
  ])('a named copy (%s) that fails to open stops counting, and the only usable one is kept', async (_, seed, damage) => {
    await wrapForController({ account: ACCOUNT, credentialId: 'cred-B', seed, deps: deps() })
    await everySeed()
    damage()
    await unwrapSavedSeeds({ ...at, deps: deps() }).catch(() => {})
    expect(removeB()).toBe(false)
    expect(blobStore().get(ACCOUNT, 'cred-B')).not.toBe(null)
  })

  it('a passkey that now answers differently has no spares, in use or saved', async () => {
    await wrapForController({ account: ACCOUNT, credentialId: 'cred-B', seed: S2, deps: deps() })
    await everySeed()
    await expect(unwrapSavedSeeds({ ...at, deps: deps({ getAssertion: assertion(6) }) })).rejects.toThrow()
    expect(removeB()).toBe(false)
    await everySeed() // it opens them again
    expect(removeB()).toBe(true)
  })

  it.each([
    ['in use', S1, BLOBS, (blob) => delete blob.openedAt],
    ['saved', S2, HELD, (list) => delete list[0].openedAt],
  ])('a copy from before the rule (%s) counts only once it is opened', async (_, seed, key, forget) => {
    await wrapForController({ account: ACCOUNT, credentialId: 'cred-B', seed, deps: deps() })
    edit(key, forget)
    expect(removeB()).toBe(false)
    await everySeed()
    expect(removeB()).toBe(true)
  })

  it('a copy that was not saved as written is not proven', async () => {
    const storage = {
      getItem: (k) => localStorage.getItem(k),
      setItem: (k, v) => {
        const all = JSON.parse(v)
        if (k === BLOBS) all[`${ACCOUNT}:cred-B`].ct = btoa('damaged on the way')
        localStorage.setItem(k, JSON.stringify(all))
      },
    }
    await wrapForController({ account: ACCOUNT, credentialId: 'cred-B', seed: S1, deps: deps({ store: blobStore(storage) }) })
    expect(blobStore().get(ACCOUNT, 'cred-B').openedAt).toBeUndefined()
  })

  it('the passkey being removed is never its own spare', async () => {
    await everySeed()
    expect(holdsOnlyCopy({ account: ACCOUNT, credentialId: CRED, remaining: [CRED] })).toBe(true)
  })

  it('a saved copy loses its name when the same ciphertext is put back unopened', async () => {
    await switchTo(S2) // S2 is now in use AND in the list, with a name
    await restoreMasterSeed({ ...at, seed: new Uint8Array(32).fill(3), deps: deps({ getAssertion: assertion(6) }) })
    const entries = heldSeedStore().list(ACCOUNT, CRED)
    expect(entries.map((e) => [e.seedId, Boolean(e.openedAt)])).toEqual([[null, false], [seedId(S1), false]])
  })

  it('a copy that did not open is no spare after it was moved to the list', async () => {
    await wrapForController({ account: ACCOUNT, credentialId: 'cred-B', seed: S1, deps: deps() })
    edit(BLOBS, (blob) => (blob.ct = btoa('damaged')))
    await switchTo(S2)
    expect(holdsOnlyCopy({ account: ACCOUNT, credentialId: 'cred-B', remaining: [CRED] })).toBe(true)
  })
})

describe('reading with the other keys', () => {
  it('a damaged entry is skipped, by every reader, and is still there after every write', async () => {
    edit(HELD, (list) => list.unshift(null, 7, {}))
    expect(await everySeed()).toEqual([1, 2])
    expect(listSavedKeys(at).saved.map((k) => k.ref)).toEqual([seedId(S2)])
    await switchTo(S2)
    await restoreMasterSeed({ ...at, seed: new Uint8Array(32).fill(3), deps: deps() })
    expect(await everySeed()).toEqual([1, 2, 3])
    expect(JSON.parse(localStorage.getItem(HELD))[`${ACCOUNT}:${CRED}`].slice(0, 3)).toEqual([null, 7, {}])
  })

  it('nobody knows what a damaged entry was, so removing its passkey still warns', async () => {
    const b = { account: ACCOUNT, credentialId: 'cred-B' }
    await wrapForController({ ...b, seed: S1, deps: deps() })
    await restoreMasterSeed({ ...b, seed: S2, deps: deps() })
    const only = () => holdsOnlyCopy({ ...at, remaining: ['cred-B'] })
    expect(only()).toBe(false)
    edit(HELD, (list) => list.push(null))
    expect(only()).toBe(true)
  })

  it('opens every saved key with one prompt, and leaves out what does not open', async () => {
    heldSeedStore().append(ACCOUNT, CRED, { v: 1, iv: btoa('0'.repeat(12)), ct: btoa('junk'), seedId: null })
    await everySeed() // the first opening is noted; later ones write nothing
    const before = snapshot()
    const d = deps()
    expect(await unwrapSavedSeeds({ ...at, deps: d })).toEqual({ seed: S1, others: [S2] })
    expect(d.getAssertion).toHaveBeenCalledTimes(1)
    expect(snapshot()).toEqual(before)
    localStorage.setItem(HELD, '{broken')
    expect(await unwrapSavedSeeds({ ...at, deps: d })).toEqual({ seed: S1, others: [] })
  })

  it('derives the same keys for a saved seed as when it is the one in use', async () => {
    const before = await ensurePasskeyEncryptionKeys({ ...at, deps: deps() })
    await switchTo(S2)
    const after = await ensurePasskeyEncryptionKeys({ ...at, deps: deps() })
    expect(after.publicKey).toEqual(before.others[0].publicKey)
    expect(after.others).toHaveLength(1)
    expect({ ...after.others[0], others: before.others }).toEqual(before)
  })

  it('a switch made in another tab during the prompt wins', async () => {
    const getAssertion = vi.fn(async () => {
      await switchTo(S2)
      return { prfOutput: new Uint8Array(32).fill(5) }
    })
    expect((await unwrapSavedSeeds({ ...at, deps: deps({ getAssertion }) })).seed).toEqual(S2)
  })
})
