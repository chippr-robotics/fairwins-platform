/**
 * The transfers a recovered-account sweep signed and has not seen the end of (spec 062, B-118).
 *
 * Forgetting one is how the same asset gets sent twice: the next sweep would sign at the network's pending
 * count, and both could go through. So each is written down BEFORE it is broadcast, and it leaves only when
 * the member has been shown how it ended.
 *
 * Kept per signed-in wallet, on this device only. Public facts only: no key, no amount. Deliberately absent
 * from `lib/backup/syncedObjects.js`, because a restored copy would describe another device's past.
 */
import { getUserPreference, saveUserPreference, removeUserPreference } from '../../utils/userStorage'

export const STORE_KEY = 'legacy_sweep_unconfirmed_v1'

/** The newest are kept. One sweep leaves one at most, so this bounds a damaged store, not a member. */
export const MAX_TRANSFERS = 50

const ADDRESS = /^0x[0-9a-f]{40}$/i
const HASH = /^0x[0-9a-f]{64}$/i
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
const isCount = (n) => Number.isSafeInteger(n) && n >= 0

/** One record with the fields below and no others, or null when any of them is not what it should be. */
function clean(record) {
  const { account, chainId, txHash, nonce, asset, to, at } = record ?? {}
  const isCoin = asset?.kind === 'native' && asset.address == null
  const isToken = asset?.kind === 'erc20' && ADDRESS.test(asset.address)
  const ok =
    ADDRESS.test(account) && ADDRESS.test(to) && HASH.test(txHash) && isCount(nonce) && isCount(chainId) && isCount(at) &&
    (isCoin || isToken) && typeof asset.symbol === 'string' && asset.symbol.length > 0 && asset.symbol.length <= 40
  if (!ok) return null
  return { account, chainId, txHash, nonce, asset: { kind: asset.kind, address: asset.address ?? null, symbol: asset.symbol }, to, at }
}

/** Records a browser would not store (storage full or blocked), by wallet. They last until a reload. */
const unsaved = new Map()
const keyOf = (owner) => String(owner ?? '').toLowerCase()

/** Read from disk each time: another tab may have written since. */
function onDisk(owner) {
  if (!owner) return []
  const transfers = getUserPreference(owner, STORE_KEY, null, true)?.transfers
  return Array.isArray(transfers) ? transfers.map(clean).filter(Boolean).slice(-MAX_TRANSFERS) : []
}

function save(owner, transfers) {
  if (!owner) return
  if (transfers.length) saveUserPreference(owner, STORE_KEY, { v: 1, transfers: transfers.slice(-MAX_TRANSFERS) }, true)
  else removeUserPreference(owner, STORE_KEY, true)
}

const all = (owner) => [
  ...onDisk(owner),
  ...(unsaved.get(keyOf(owner)) ?? []).map((t) => ({ ...t, unsaved: true })),
]

/** What is remembered of one recovered account on one chain, oldest first. `unsaved` is true on one a reload loses. */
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

/** Forget the transfers with these hashes: the member has been shown how they ended. */
export function forgetTransfers(owner, txHashes) {
  const stays = (t) => !txHashes.some((hash) => same(hash, t.txHash))
  const before = onDisk(owner)
  const after = before.filter(stays)
  if (after.length !== before.length) save(owner, after)
  if (unsaved.has(keyOf(owner))) unsaved.set(keyOf(owner), unsaved.get(keyOf(owner)).filter(stays))
}
