/**
 * Does a matching ECDSA signature still speak for this account? (spec 126)
 *
 * Contract: specs/126-retired-key-verdicts-and-frame-reads/contracts/account-key-verdict.md.
 *
 * Call this ONLY after recovery has produced the claimed account, on the chain the action is for.
 * The classification rule is `@fairwins/intent-types/account-code`; this module reads the code and
 * maps the class to what a verifier does:
 *
 *   'live'         no code, or an EIP-7702 delegation. The match counts.
 *   'retired'      the account turned its original key off. Refuse; do NOT ask ERC-1271.
 *   'ask-account'  a contract account. The match does not count; ERC-1271 decides.
 *   'unverifiable' the code could not be read. Retryable; never a verdict.
 *
 * A CALLER ACCEPTS ONLY 'live' (or an ERC-1271 'valid' after 'ask-account') and refuses everything
 * else, so a verdict it does not know is refused.
 */
import { ethers } from 'ethers'
import { classifyAccountCode } from '@fairwins/intent-types/account-code'

/** One overall bound per read: enough for the failover provider to move past one dead endpoint. */
export const ACCOUNT_READ_DEADLINE_MS = 6000
export const ACCOUNT_CACHE_TTL_MS = 60_000
export const ACCOUNT_CACHE_MAX_ENTRIES = 10_000

const VERDICT_BY_CLASS = Object.freeze({
  none: 'live',
  delegated: 'live',
  retired: 'retired',
  contract: 'ask-account',
})

const ERC1271_IFACE = new ethers.Interface([
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
])
const ERC1271_MAGIC = '0x1626ba7e'

function withDeadline(promise, ms) {
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`account read exceeded ${ms}ms`)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}

/** @returns {Promise<'none'|'delegated'|'retired'|'contract'|null>} null when it could not be read */
async function readClass(provider, account, deadlineMs) {
  try {
    // A missing provider or method throws here, inside the try, and reads as unreadable.
    return classifyAccountCode(await withDeadline(provider.getCode(account.toLowerCase()), deadlineMs))
  } catch {
    return null
  }
}

const verdictFor = (codeClass) => VERDICT_BY_CLASS[codeClass] ?? 'unverifiable'

/**
 * A FRESH read. Relayed intents and payments use only this.
 *
 * @returns {Promise<'live'|'retired'|'ask-account'|'unverifiable'>}
 */
export async function readAccountKey(provider, account, { deadlineMs = ACCOUNT_READ_DEADLINE_MS } = {}) {
  return verdictFor(await readClass(provider, account, deadlineMs))
}

/** The reader a verifier gets when no shared cache is wired in: every read is fresh. */
export const FRESH_ACCOUNT_KEYS = Object.freeze({
  read: ({ provider, account }) => readAccountKey(provider, account),
})

/**
 * The member-API / API-key cache. ONE instance per gateway.
 *
 * It holds the CODE CLASS only, never a verdict on a signature and never an ERC-1271 answer, so a
 * cached entry cannot make a signature valid or revive a revoked key. A failed read is never
 * stored. The TTL runs from when the read started and a hit does not extend it. Bounded, evicting
 * oldest first: anyone can sign grants with new keys, so entries are caller-controlled.
 */
export function createAccountKeyCache({
  now = () => Date.now(),
  ttlMs = ACCOUNT_CACHE_TTL_MS,
  maxEntries = ACCOUNT_CACHE_MAX_ENTRIES,
  deadlineMs = ACCOUNT_READ_DEADLINE_MS,
} = {}) {
  const entries = new Map()
  const inflight = new Map()

  async function fill(key, provider, account) {
    const fetchedAt = now()
    const codeClass = await readClass(provider, account, deadlineMs)
    if (codeClass !== null) {
      entries.delete(key)
      while (entries.size >= maxEntries) entries.delete(entries.keys().next().value)
      entries.set(key, { codeClass, fetchedAt })
    }
    return codeClass
  }

  return {
    /** @returns {Promise<'live'|'retired'|'ask-account'|'unverifiable'>} */
    async read({ chainId, provider, account }) {
      const key = `${chainId}:${String(account).toLowerCase()}`
      const hit = entries.get(key)
      if (hit && now() - hit.fetchedAt < ttlMs) return verdictFor(hit.codeClass)

      let pending = inflight.get(key)
      if (!pending) {
        pending = fill(key, provider, account).finally(() => inflight.delete(key))
        inflight.set(key, pending)
      }
      return verdictFor(await pending)
    },
    get size() {
      return entries.size
    },
  }
}

const EXECUTION_FAILURE_RE = /revert|invalid opcode|out of gas/i
/** At least a 4-byte selector. */
const REVERT_DATA_RE = /^0x[0-9a-fA-F]{8,}$/

/**
 * Did the node EXECUTE the call and see it fail?
 *
 * The ethers error code does not say: it reports every JSON-RPC error on `eth_call` as
 * CALL_EXCEPTION, including rate limits, "header not found" and internal errors. So the node's own
 * error (`info.error`) is read, and only these count: code 3, hex revert data, or a message (or
 * Nethermind-style data string) saying revert, invalid opcode or out of gas. Anything else is
 * unrecognised, and unrecognised is not an answer.
 */
export function isExecutionFailure(err) {
  const node = err?.info?.error
  if (!node || typeof node !== 'object') return false
  if (node.code === 3) return true
  if (typeof node.message === 'string' && EXECUTION_FAILURE_RE.test(node.message)) return true
  const data = typeof node.data === 'string' ? node.data : node.data?.data
  return typeof data === 'string' && (REVERT_DATA_RE.test(data) || /^reverted/i.test(data))
}

/**
 * Ask a contract account whether it stands behind a digest (ERC-1271), three-valued. A failed
 * execution (see above) or a wrong or empty return value is the account declining; a call that
 * could not be made, or an error we do not recognise, says nothing.
 *
 * @returns {Promise<'valid'|'invalid'|'unverifiable'>}
 */
export async function askAccount(provider, account, digest, signature, { deadlineMs = ACCOUNT_READ_DEADLINE_MS } = {}) {
  let data
  try {
    data = ERC1271_IFACE.encodeFunctionData('isValidSignature', [digest, signature])
  } catch {
    return 'invalid' // not bytes: there is nothing to ask about
  }
  try {
    const ret = await withDeadline(provider.call({ to: account, data }), deadlineMs)
    if (typeof ret !== 'string') return 'unverifiable'
    return ret.length >= 10 && ret.slice(0, 10).toLowerCase() === ERC1271_MAGIC ? 'valid' : 'invalid'
  } catch (e) {
    return isExecutionFailure(e) ? 'invalid' : 'unverifiable'
  }
}

/** Refusal wording shared by the three verifiers, so no surface says something another would not. */
export const keyReasons = Object.freeze({
  retired: (network) =>
    `the account turned its original key off on ${network}, so a signature from that key is not accepted`,
  declined: (network) =>
    `the signature matched the key, but the address is a contract account on ${network} and the account did not accept it`,
  paymentContract: (network) =>
    `the signature matched the key, but the address is a contract account on ${network}; payments are accepted here from key-held accounts only`,
  unreadable: (network) =>
    `whether the account still accepts this key could not be read on ${network}, so nothing was decided`,
})
