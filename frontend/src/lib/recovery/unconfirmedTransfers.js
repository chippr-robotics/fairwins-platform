/**
 * The transfers a recovered-account sweep signed and has not seen the end of (spec 062, B-118).
 *
 * Forgetting one is how the same asset gets sent twice: the next sweep would sign at the network's pending
 * count, and both could go through. So each is written down BEFORE it is broadcast, and it leaves only when
 * the member has been shown how it ended. There is no limit on how many are kept, because a limit would
 * forget one: a browser that runs out of room keeps the newest in memory and the member is told so.
 *
 * Kept per signed-in wallet, on this device only. Public facts only: no key, no amount. Deliberately absent
 * from `lib/backup/syncedObjects.js`, because a restored copy would describe another device's past.
 */
import { getUserPreference, saveUserPreference, removeUserPreference } from '../../utils/userStorage'

export const STORE_KEY = 'legacy_sweep_unconfirmed_v1'

// A regular expression turns what it tests into text, and a list of one address reads as that address.
const isText = (shape) => (value) => typeof value === 'string' && shape.test(value)
const isAddress = isText(/^0x[0-9a-f]{40}$/i)
const isHash = isText(/^0x[0-9a-f]{64}$/i)
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
const isCount = (n) => Number.isSafeInteger(n) && n >= 0

/** One record with the fields below and no others, or null when any of them is not what it should be. */
function clean(record) {
  const { account, chainId, txHash, nonce, asset, to, at, setAside } = record ?? {}
  const isCoin = asset?.kind === 'native' && asset.address == null
  const isToken = asset?.kind === 'erc20' && isAddress(asset.address)
  const ok =
    isAddress(account) && isAddress(to) && isHash(txHash) && isCount(nonce) && isCount(chainId) && isCount(at) &&
    (isCoin || isToken) && typeof asset.symbol === 'string' && asset.symbol.length > 0 && asset.symbol.length <= 40
  if (!ok) return null
  return {
    account, chainId, txHash, nonce, asset: { kind: asset.kind, address: asset.address ?? null, symbol: asset.symbol }, to, at,
    ...(setAside === true && { setAside }),
  }
}

/** Records a browser would not store (storage full or blocked), by wallet. They last until a reload. */
const unsaved = new Map()
/** The ones the member stopped waiting for since this page loaded, whether or not the browser stored that. */
const setAsideHere = new Set()
const keyOf = (owner) => String(owner ?? '').toLowerCase()

/** Read from disk each time: another tab may have written since. */
function onDisk(owner) {
  if (!owner) return []
  const transfers = getUserPreference(owner, STORE_KEY, null, true)?.transfers
  return Array.isArray(transfers) ? transfers.map(clean).filter(Boolean) : []
}

function save(owner, transfers) {
  if (!owner) return
  if (transfers.length) saveUserPreference(owner, STORE_KEY, { v: 1, transfers }, true)
  else removeUserPreference(owner, STORE_KEY, true)
}

const all = (owner) =>
  [...onDisk(owner), ...(unsaved.get(keyOf(owner)) ?? []).map((t) => ({ ...t, unsaved: true }))].map((t) =>
    setAsideHere.has(keyOf(t.txHash)) ? { ...t, setAside: true } : t,
  )

/**
 * What is remembered of one recovered account on one chain, oldest first. `unsaved` is true on one a reload
 * loses, `setAside` on one the member stopped waiting for.
 */
export const listUnconfirmed = (owner, { account, chainId }) =>
  all(owner).filter((t) => same(t.account, account) && t.chainId === Number(chainId))

/** Remember a transfer. One already known is left as it is. */
export function rememberTransfer(owner, { at = Date.now(), ...facts }) {
  const record = clean({ ...facts, chainId: Number(facts.chainId), at })
  const known = (transfers) => transfers.some((t) => same(t.txHash, facts.txHash))
  if (!record || known(all(owner))) return
  save(owner, [...onDisk(owner), record])
  if (!known(onDisk(owner))) unsaved.set(keyOf(owner), [...(unsaved.get(keyOf(owner)) ?? []), record])
}

/** The member stops waiting for this one. It is not forgotten: it is still checked, and its ending is still shown. */
export function setTransferAside(owner, txHash) {
  setAsideHere.add(keyOf(txHash))
  const before = onDisk(owner)
  if (before.some((t) => same(t.txHash, txHash))) {
    save(owner, before.map((t) => (same(t.txHash, txHash) ? { ...t, setAside: true } : t)))
  }
}

/** Forget the transfers with these hashes: the member has been shown how they ended. */
export function forgetTransfers(owner, txHashes) {
  const stays = (t) => !txHashes.some((hash) => same(hash, t.txHash))
  const before = onDisk(owner)
  const after = before.filter(stays)
  if (after.length !== before.length) save(owner, after)
  if (unsaved.has(keyOf(owner))) unsaved.set(keyOf(owner), unsaved.get(keyOf(owner)).filter(stays))
}
