/**
 * Which Bitcoin sends from this browser have not confirmed (B-042).
 *
 * The wallet keeps the coins of a send in memory only, so after a reload nothing here knew that one
 * was on its way. Switching encryption keys closes the wallet, and is refused while a send is
 * pending, so the transaction id is written down BEFORE the transaction is broadcast and removed
 * once it is known to have confirmed or never to have arrived.
 *
 * Public facts only (account, network, transaction id, time). Device-only: not in the backup.
 */
const KEY = 'fairwins.bitcoin.pendingSends.v1'
/** A transaction the network does not know may still be on its way for this long. */
export const ARRIVAL_GRACE_MS = 10 * 60_000
/** Nodes drop an unconfirmed transaction after 14 days. A read that keeps failing blocks no longer. */
export const FORGET_AFTER_MS = 14 * 24 * 60 * 60_000

/** Records storage had no room for. They last as long as the page, like the coins used to. */
let unsaved = []

export function pendingSendStore(storage = globalThis.localStorage, now = Date.now) {
  const write = (records) => storage.setItem(KEY, JSON.stringify(records))
  const read = () => {
    try {
      const records = JSON.parse(storage.getItem(KEY) || '[]')
      if (Array.isArray(records)) return records
    } catch {
      /* fall through */
    }
    // Unreadable is not "none". One record stands for whatever was lost, and ages out like any other.
    const unknown = [{ account: null, networkId: null, txid: null, sentAt: now() }]
    try {
      write(unknown)
    } catch {
      /* it will be asked again */
    }
    return unknown
  }
  const isIt = (r, account, txid) => r.txid === txid && r.account === account.toLowerCase()
  return {
    list(account) {
      return [...read(), ...unsaved].filter((r) => r.account === null || r.account === account.toLowerCase())
    },
    /** @returns {boolean} false when this send was already recorded, by an earlier attempt */
    add(account, { networkId, txid }) {
      if (this.list(account).some((r) => isIt(r, account, txid))) return false
      const record = { account: account.toLowerCase(), networkId, txid, sentAt: now() }
      try {
        write([...read(), record])
      } catch {
        unsaved.push(record)
      }
      return true
    },
    remove(account, txid) {
      const others = (r) => !(txid === null ? r.txid === null : isIt(r, account, txid))
      unsaved = unsaved.filter(others)
      const records = read()
      if (records.every(others)) return
      try {
        write(records.filter(others))
      } catch {
        /* It is looked up again next time. */
      }
    },
  }
}

/**
 * Ask the network about every recorded send, and forget the settled ones.
 * @returns {Promise<'none'|'pending'|'unreadable'>} `unreadable`: we could not find out
 */
export async function checkPendingSends({ account, gateway, store = pendingSendStore(), now = Date.now }) {
  const states = await Promise.all(
    store.list(account).map(async ({ networkId, txid, sentAt }) => {
      const age = now() - sentAt
      let status = null
      try {
        status = txid && (await gateway.getTxStatus(networkId, txid))
      } catch {
        /* unreadable */
      }
      if (status?.ok && status.found && !status.confirmed) return 'pending'
      if (status?.ok && !status.found && age < ARRIVAL_GRACE_MS) return 'pending'
      if (!status?.ok && age < FORGET_AFTER_MS) return 'unreadable'
      store.remove(account, txid)
      return 'none'
    })
  )
  return ['pending', 'unreadable'].find((s) => states.includes(s)) ?? 'none'
}
