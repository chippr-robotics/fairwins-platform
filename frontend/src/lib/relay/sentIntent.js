/**
 * What is known about a signed intent AFTER it was posted (B-054).
 *
 * When the relayer's answer never arrives, things can still be established without it: what the chain
 * says (the durable record), what the gateway says it did, and whether the intent can still execute at
 * all. And two things can be done that cannot act twice: the member sends the SAME signed request from
 * their own wallet, or cancels its nonce.
 *
 * A USED NONCE IS NOT "DONE". Cancelling uses it too. Only the events tell them apart, and when they
 * cannot be read the answer is `used`: carried out or cancelled, we do not know which.
 *
 * The record of an unsettled intent is kept on this device until it is settled. It holds the signed
 * request and no key; its signatures are dropped once it has expired. It is deliberately not part of
 * the backup.
 */
import { encodeFunctionData, formatUnits, parseAbi } from 'viem'
import { ENTRYPOINT_ABI, entrypointCall } from '@fairwins/intent-types/entrypoints'
import { readContract } from '../chains/readContract'
import { getPublicClient } from '../chains/publicClient'
import { INTENT_ACTIONS, stablecoinDomain } from './intentTypes'

const STORE_KEY = 'fw_relay_unsettled_v1'
/** Past this, an unsettled record has long expired on chain and says nothing anyone needs. */
const KEEP_MS = 7 * 24 * 3600 * 1000
const CHAIN_READ_DEADLINE_MS = 8000
/** How far past `validBefore` a block must be before "it can never execute" survives a reorg. */
export const EXPIRY_MARGIN_S = 120
/** Signatures are dropped this long after expiry, by the device clock (which may be wrong). */
const STRIP_AFTER_S = 3600
/** Event search: windows a public RPC accepts, over at most this many blocks, at one block a second. */
const LOG_WINDOW = 5000n
const LOG_MAX_BLOCKS = 40_000

const NONCE_ABI = parseAbi([
  'function authorizationState(address, bytes32) view returns (bool)',
  'function invalidateNonce(bytes32 nonce)',
])
const OUTCOME_EVENTS = {
  intent: {
    abi: parseAbi([
      'event IntentNonceUsed(address indexed signer, bytes32 indexed nonce)',
      'event NonceInvalidated(address indexed signer, bytes32 indexed nonce)',
    ]),
    names: ['IntentNonceUsed', 'NonceInvalidated'],
    args: ['signer', 'nonce'],
  },
  // A pool join's nonce is the token's own (EIP-3009).
  token: {
    abi: parseAbi([
      'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
      'event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)',
    ]),
    names: ['AuthorizationUsed', 'AuthorizationCanceled'],
    args: ['authorizer', 'nonce'],
  },
}
const entrypoints = parseAbi(ENTRYPOINT_ABI)

export const signerOf = (intent) =>
  intent.authorization?.from ?? intent.params?.[INTENT_ACTIONS[intent.action]?.actorField] ?? null

/** The contract (or token) that records the nonce as used. */
function nonceContract(intent) {
  const meta = INTENT_ACTIONS[intent.action]
  if (meta.authOnly) return stablecoinDomain(intent.chainId).verifyingContract
  return meta.verifyingContractParam ? intent.params[meta.verifyingContractParam] : intent.targetContract
}

/** viem takes integers as bigints; the intent carries them as strings and numbers. */
function toAbiValue(input, value) {
  if (input.type.endsWith('[]')) {
    const item = { ...input, type: input.type.slice(0, -2) }
    return value.map((v) => toAbiValue(item, v))
  }
  if (input.type === 'tuple') {
    return input.components.map((c, i) => toAbiValue(c, Array.isArray(value) ? value[i] : value[c.name]))
  }
  return /^u?int/.test(input.type) ? BigInt(value) : value
}

/** Whether the signatures needed to send it are still held. */
export function canSendSigned(intent) {
  const meta = INTENT_ACTIONS[intent.action]
  if (meta.intentClass === 'payment' && !intent.authorization?.r) return false
  return Boolean(meta.authOnly || intent.signature)
}

/**
 * The transaction that carries this signed intent: the relayer's own call, sendable by anyone.
 * Same nonce, so the contract lets only one of the two take effect.
 */
export function intentTransaction(intent) {
  const { functionName, args } = entrypointCall(intent.action, intent.params, signerOf(intent), intent)
  const item = entrypoints.find((entry) => entry.name === functionName)
  return {
    to: intent.targetContract,
    data: encodeFunctionData({ abi: [item], functionName, args: item.inputs.map((input, i) => toAbiValue(input, args[i])) }),
  }
}

/** The transaction that makes this intent unusable, or null (a pool join has no nonce of ours). */
export function cancelTransaction(intent) {
  if (INTENT_ACTIONS[intent.action]?.authOnly) return null
  return {
    to: nonceContract(intent),
    data: encodeFunctionData({ abi: NONCE_ABI, functionName: 'invalidateNonce', args: [intent.uniquenessMarker] }),
  }
}

/** Which of the two ways the nonce was used, from the events; `used` when that cannot be read. */
async function howUsed(client, intent, latest, recordedAt) {
  const events = INTENT_ACTIONS[intent.action].authOnly ? OUTCOME_EVENTS.token : OUTCOME_EVENTS.intent
  const [who, what] = events.args
  const age = recordedAt ? Math.ceil((Date.now() - recordedAt) / 1000) + 600 : LOG_MAX_BLOCKS
  const span = BigInt(Math.min(Math.max(age, 0), LOG_MAX_BLOCKS))
  const floor = latest > span ? latest - span : 0n
  for (let toBlock = latest; toBlock >= floor; toBlock -= LOG_WINDOW) {
    const fromBlock = toBlock - LOG_WINDOW + 1n > floor ? toBlock - LOG_WINDOW + 1n : floor
    for (const [index, name] of events.names.entries()) {
      const logs = await client.getLogs({
        address: nonceContract(intent),
        event: events.abi.find((e) => e.name === name),
        args: { [who]: signerOf(intent), [what]: intent.uniquenessMarker },
        fromBlock,
        toBlock,
      })
      if (logs.length) return { state: index === 0 ? 'executed' : 'cancelled', txHash: logs[0].transactionHash }
    }
    if (fromBlock === floor) break
  }
  return { state: 'used' }
}

/**
 * What the chain says:
 *   executed | cancelled   from the events, with the transaction hash
 *   used                   one of those two, and which could not be read
 *   unused                 not yet
 *   dead                   unused at a block safely past `validBefore`, so it never can
 *   null                   unreadable, which is no verdict at all
 */
export async function readState(intent, { recordedAt } = {}) {
  let timer
  let used = false
  try {
    const read = async () => {
      const client = getPublicClient(intent.chainId)
      const block = await client.getBlock()
      used = Boolean(
        await readContract(intent.chainId, {
          address: nonceContract(intent),
          abi: NONCE_ABI,
          functionName: 'authorizationState',
          args: [signerOf(intent), intent.uniquenessMarker],
          blockNumber: block.number,
        })
      )
      if (used) return howUsed(client, intent, block.number, recordedAt)
      return { state: block.timestamp > BigInt(intent.validBefore) + BigInt(EXPIRY_MARGIN_S) ? 'dead' : 'unused' }
    }
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('read deadline passed')), CHAIN_READ_DEADLINE_MS)
    })
    return await Promise.race([read(), deadline])
  } catch {
    return { state: used ? 'used' : null }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One pass at settling an intent with no answer.
 *
 * @returns {Promise<{kind: 'executed'|'cancelled'|'used'|'not-sent'|'accepted'|'pending',
 *   txHash?: string, intentId?: string}>} `not-sent` means it never will take effect from the relayer:
 *   the gateway says it never submitted it, or it has expired.
 */
export async function findOut(intent, relayer) {
  const chain = await readState(intent, { recordedAt: recordedAt(intent) })
  if (chain.state === 'executed' || chain.state === 'cancelled' || chain.state === 'used') {
    return { kind: chain.state, ...(chain.txHash ? { txHash: chain.txHash } : {}) }
  }
  if (chain.state === 'dead') return { kind: 'not-sent' }
  const held = (await relayer?.lookupIntent?.(intent.chainId, intent.uniquenessMarker)) ?? null
  if (held?.state === 'accepted' && held.intentId) return { kind: 'accepted', intentId: held.intentId }
  if (held?.state === 'not_submitted') return { kind: 'not-sent' }
  return { kind: 'pending' }
}

// --- comparing and describing requests ------------------------------------------------------------

/** What an action is about, so an unsettled claim on one wager does not hold up another. */
export function subjectOf(params = {}) {
  return String(params.wagerId ?? params.pool ?? params.voucherId ?? '').toLowerCase()
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]))
  }
  if (value === undefined || value === null) return null
  const text = String(value)
  return /^0x[0-9a-fA-F]*$/.test(text) ? text.toLowerCase() : text
}

/** Fields signIntent adds to every message; fresh each time and not part of what is being asked. */
const ADDED_BY_SIGNING = ['nonce', 'validAfter', 'validBefore', 'paymentNonce']

/**
 * Whether the earlier signed intent asks for exactly what is being asked for now: every parameter,
 * the payment and the contract. Only then may it stand in for the new request. Anything that differs,
 * including a freshly computed deadline, is a different request.
 */
export function sameRequest(intent, { params = {}, value, targetContract } = {}) {
  const skip = [...ADDED_BY_SIGNING, INTENT_ACTIONS[intent.action]?.actorField]
  const strip = (p) => canonical(Object.fromEntries(Object.entries(p).filter(([k, v]) => !skip.includes(k) && v !== undefined)))
  return (
    JSON.stringify(strip(intent.params)) === JSON.stringify(strip(params)) &&
    canonical(intent.authorization?.value) === canonical(value) &&
    (!targetContract || canonical(intent.targetContract) === canonical(targetContract))
  )
}

/**
 * A request was settled away from the page that shows its subject, so that page re-reads. Sent by the
 * standing notice; a press settles inside its own page's handlers, which re-read already.
 */
const REQUEST_SETTLED = 'fw:request-settled'

export function announceSettled(intent, kind) {
  window.dispatchEvent(
    new CustomEvent(REQUEST_SETTLED, { detail: { action: intent.action, chainId: Number(intent.chainId), kind } })
  )
}

export function onRequestSettled(listener) {
  const handle = (event) => listener(event.detail)
  window.addEventListener(REQUEST_SETTLED, handle)
  return () => window.removeEventListener(REQUEST_SETTLED, handle)
}

const short = (address) => `${String(address).slice(0, 6)}…${String(address).slice(-4)}`
/** Relayed payments are the chain's stablecoin, which has six decimals. */
const amount = (units) => formatUnits(BigInt(units), 6)

const DESCRIPTIONS = {
  createWager: (p) => `create a wager against ${short(p.opponent)}`,
  acceptWager: (p) => `accept wager ${p.wagerId}`,
  acceptOpenWager: (p) => `accept wager ${p.wagerId}`,
  claimPayout: (p) => `claim the winnings of wager ${p.wagerId}`,
  claimRefund: (p) => `claim the refund of wager ${p.wagerId}`,
  declareDraw: (p) => `declare a draw on wager ${p.wagerId}`,
  revokeDraw: (p) => `withdraw your draw on wager ${p.wagerId}`,
  cancelOpen: (p) => `cancel wager ${p.wagerId}`,
  declineWager: (p) => `decline wager ${p.wagerId}`,
  declareWinner: (p) => `declare ${short(p.winner)} the winner of wager ${p.wagerId}`,
  purchaseTier: () => 'buy a membership',
  upgradeTier: () => 'upgrade your membership',
  extendMembership: () => 'extend your membership',
  redeemVoucher: (p) => `redeem voucher ${p.voucherId}`,
  poolCreate: (p) => `create a pool with a buy-in of ${amount(p.buyIn)}`,
  poolJoin: (p) => `join pool ${short(p.pool)}`,
  poolCloseJoining: (p) => `close joining on pool ${short(p.pool)}`,
  poolCancel: (p) => `cancel pool ${short(p.pool)}`,
  poolProposeOutcome: (p) =>
    `propose paying ${p.entries.map((e) => `${amount(e.amount)} to ${short(e.winner)}`).join(', ')} from pool ${short(p.pool)}`,
  poolApprove: (p) => `approve payout proposal ${short(p.proposalId)} in pool ${short(p.pool)}`,
  poolClaim: (p) => `claim from pool ${short(p.pool)} to ${short(p.recipient)}`,
  poolRefund: (p) => `take the refund from pool ${short(p.pool)}`,
}

/** "declare 0x12…ab the winner of wager 5, paying 3 USDC" */
export function describeRequest(intent) {
  try {
    const what = DESCRIPTIONS[intent.action]?.(intent.params) ?? intent.action
    const paid = intent.authorization?.value
    return paid ? `${what}, paying ${amount(paid)} USDC` : what
  } catch {
    return intent.action
  }
}

/** The same facts as separate strings, for the dialog's list. Addresses in full, to be compared. */
export function detailsOf(intent) {
  try {
    const p = intent.params
    const entries = Array.isArray(p.entries) ? p.entries : null
    const paid = intent.authorization?.value
    return {
      amount: paid ? `${amount(paid)} USDC` : entries ? entries.map((e) => amount(e.amount)).join(', ') : null,
      winner: entries ? entries.map((e) => e.winner).join(', ') : (p.winner ?? null),
      opponent: p.opponent ?? null,
      recipient: p.recipient ?? null,
    }
  } catch {
    return {}
  }
}

// --- the unsettled records --------------------------------------------------------------------------

/** Set only while storage will not take a write; then it is the truth for this tab. */
let unsaved = null

const isHex = (v, bytes) => typeof v === 'string' && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(v)

/** Anything else in storage is ignored: a bad record must never block an action. */
function isRecord(record) {
  const intent = record?.intent
  return (
    Number.isFinite(record?.at) &&
    Object.hasOwn(INTENT_ACTIONS, intent?.action ?? '') &&
    Number.isInteger(intent.chainId) &&
    isHex(intent.targetContract, 20) &&
    isHex(intent.uniquenessMarker, 32) &&
    Number.isFinite(Number(intent.validBefore)) &&
    typeof intent.params === 'object' &&
    intent.params !== null &&
    isHex(signerOf(intent), 20)
  )
}

/** An expired request can no longer be sent, so its signatures are not kept. */
function stripExpired(record) {
  if (Number(record.intent.validBefore) + STRIP_AFTER_S > Date.now() / 1000) return record
  const { signature: _signature, authorization, ...intent } = record.intent
  if (authorization) {
    const { v: _v, r: _r, s: _s, ...rest } = authorization
    intent.authorization = rest
  }
  return { ...record, intent }
}

function load() {
  let records = unsaved
  if (!records) {
    try {
      records = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? '[]')
    } catch {
      records = []
    }
  }
  if (!Array.isArray(records)) return []
  const cutoff = Date.now() - KEEP_MS
  return records.filter((r) => isRecord(r) && r.at > cutoff).map(stripExpired)
}

// The standing notice reads these records, so it is told when they change.
const listeners = new Set()
let version = 0
/** Being posted or polled by this tab now: not something to raise with the member yet. */
const inFlight = new Set()

function changed() {
  version += 1
  for (const listener of listeners) listener()
}

export const unsettledVersion = () => version

export function subscribeUnsettled(listener) {
  listeners.add(listener)
  const onStorage = (event) => {
    if (event.key === STORE_KEY || event.key === null) changed()
  }
  window.addEventListener('storage', onStorage) // another tab
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function markInFlight(intent, on = true) {
  if (on) inFlight.add(intent.uniquenessMarker)
  else inFlight.delete(intent.uniquenessMarker)
  changed()
}

/** Every unsettled intent signed by one of these accounts that nothing is working on. */
export function listOpen(signers) {
  const own = new Set(signers.filter(Boolean).map((s) => String(s).toLowerCase()))
  return load()
    .map((r) => r.intent)
    .filter((intent) => own.has(String(signerOf(intent)).toLowerCase()) && !inFlight.has(intent.uniquenessMarker))
}

function save(records) {
  try {
    if (records.length) window.localStorage.setItem(STORE_KEY, JSON.stringify(records))
    else window.localStorage.removeItem(STORE_KEY)
    unsaved = null
  } catch {
    unsaved = records
  }
  changed()
}

const others = (intent) => load().filter((r) => r.intent.uniquenessMarker !== intent.uniquenessMarker)

export function rememberUnsettled(intent) {
  save([...others(intent), { at: Date.now(), intent }])
}

export function forgetUnsettled(intent) {
  save(others(intent))
}

export function recordedAt(intent) {
  return load().find((r) => r.intent.uniquenessMarker === intent.uniquenessMarker)?.at
}

/**
 * The unsettled intents of this signer for this action and subject, oldest first. With no signer
 * named there are none: another account's request is never this account's.
 */
export function listUnsettled({ chainId, action, subject, signer }) {
  if (!signer) return []
  return load()
    .map((r) => r.intent)
    .filter(
      (intent) =>
        intent.action === action &&
        intent.chainId === Number(chainId) &&
        subjectOf(intent.params) === subject &&
        String(signerOf(intent)).toLowerCase() === signer.toLowerCase()
    )
}

// --- one send at a time -----------------------------------------------------------------------------

const held = new Set()

/**
 * Claim `key` for this tab and, where the browser has Web Locks, for every tab of this origin.
 * Resolves a release function, or null when someone else holds it.
 */
export async function claimSend(key) {
  if (held.has(key)) return null
  held.add(key)
  let release = () => {}
  const locks = globalThis.navigator?.locks
  if (locks?.request) {
    const granted = await new Promise((resolve) => {
      locks
        .request(`fw-relay:${key}`, { ifAvailable: true }, (lock) => {
          if (!lock) return resolve(false)
          return new Promise((done) => {
            release = done
            resolve(true)
          })
        })
        .catch(() => resolve(true)) // no lock to be had is not "someone else holds it"
    })
    if (!granted) {
      held.delete(key)
      return null
    }
  }
  return () => {
    held.delete(key)
    release()
  }
}
