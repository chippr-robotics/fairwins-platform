/**
 * Which Bitcoin sends from this browser have not confirmed (B-042).
 *
 * The wallet keeps the coins of a send in memory only, so after a reload nothing here knew that one
 * was on its way. Switching encryption keys closes the wallet: a member who no longer sees the send
 * may take it for lost and pay again. So the transaction id is written down BEFORE the transaction
 * is broadcast, and the member is warned until the network says it is settled.
 *
 * It is a warning and no more, so nothing here throws and an entry that makes no sense is skipped: a
 * damaged record must never stop a send or a switch. An entry is only ever dropped on the network's
 * word, never because of its age: the clock is the device's, and can be wrong.
 *
 * Public facts only (account, network, transaction id, time). Device-only: not in the backup.
 */
const KEY = 'fairwins.bitcoin.pendingSends.v1'
/**
 * The network may not know a transaction yet, or have lost sight of it for a moment. This long after
 * it FIRST said so, and still does, it is no longer waited for. It may still be mined.
 */
export const ARRIVAL_GRACE_MS = 10 * 60_000

/** Records storage had no room for. They last as long as the page, like the coins used to. */
let unsaved = []

const makesSense = (r) =>
  typeof r?.account === 'string' && typeof r.networkId === 'string' && /^[0-9a-f]{64}$/i.test(r.txid)

export function pendingSendStore(storage) {
  const at = () => storage ?? globalThis.localStorage
  const read = () => {
    try {
      const records = JSON.parse(at().getItem(KEY) || '[]')
      return Array.isArray(records) ? records.filter(makesSense) : []
    } catch {
      return []
    }
  }
  const write = (records) => {
    try {
      at().setItem(KEY, JSON.stringify(records))
      return true
    } catch {
      return false
    }
  }
  const isIt = (r, account, txid) => r.txid === txid && r.account === account.toLowerCase()
  const change = (account, txid, edit) => {
    const apply = (records) => records.flatMap((r) => (isIt(r, account, txid) ? edit(r) : [r]))
    unsaved = apply(unsaved)
    const records = read()
    if (records.some((r) => isIt(r, account, txid))) write(apply(records))
  }
  return {
    list(account) {
      return [...read(), ...unsaved].filter((r) => r.account === account.toLowerCase())
    },
    /** @returns {boolean} false when this send was already recorded, by an earlier attempt */
    add(account, { networkId, txid }) {
      if (this.list(account).some((r) => isIt(r, account, txid))) return false
      const record = { account: account.toLowerCase(), networkId, txid }
      if (!write([...read(), record])) unsaved.push(record)
      return true
    },
    remove(account, txid) {
      change(account, txid, () => [])
    },
    /** Since when the network has said it does not know this one. `undefined` once it does. */
    setMissingSince(account, txid, missingSince) {
      if (this.list(account).every((r) => !isIt(r, account, txid) || r.missingSince === missingSince)) return
      change(account, txid, (r) => [{ ...r, missingSince }])
    },
  }
}

/**
 * Ask the network about every recorded send, and forget the settled ones.
 * @returns {Promise<{state: 'none'|'pending'|'unreadable', txids: string[]}>} `unreadable`: we could
 *   not find out about any that is left. `txids`: every send that is not known to be settled.
 */
export async function checkPendingSends({ account, gateway, store = pendingSendStore(), now = Date.now }) {
  const unreadable = new Set()
  await Promise.all(
    store.list(account).map(async ({ networkId, txid, missingSince }) => {
      let status = null
      try {
        status = await gateway.getTxStatus(networkId, txid)
      } catch {
        /* unreadable */
      }
      if (!status?.ok) return unreadable.add(txid)
      if (status.found) return status.confirmed ? store.remove(account, txid) : store.setMissingSince(account, txid, undefined)
      if (missingSince === undefined || missingSince > now()) return store.setMissingSince(account, txid, now())
      if (now() - missingSince >= ARRIVAL_GRACE_MS) store.remove(account, txid)
    })
  )
  // Read again after the answers: another tab may have started a send while we waited.
  const txids = store.list(account).map((r) => r.txid)
  if (txids.length === 0) return { state: 'none', txids }
  return { state: txids.every((id) => unreadable.has(id)) ? 'unreadable' : 'pending', txids }
}
