/**
 * What is known about a signed intent AFTER it was posted (B-054).
 *
 * When the relayer's answer never arrives, three things can still be established without it:
 * what the chain says (`authorizationState`, the durable record), what the gateway says it did, and
 * whether the intent can still execute at all. And two things can be done that cannot act twice:
 * the member sends the SAME signed request from their own wallet, or cancels its nonce.
 *
 * The record of an unsettled intent is kept on this device until it is settled, so a reload or a
 * reopened dialog cannot sign a second copy without knowing about the first. It holds the signed
 * request (what was posted to the gateway: it authorizes only that action) and no key. It is
 * deliberately not part of the backup.
 */
import { encodeFunctionData, parseAbi } from 'viem'
import { ENTRYPOINT_ABI, entrypointCall } from '@fairwins/intent-types/entrypoints'
import { readContract } from '../chains/readContract'
import { getPublicClient } from '../chains/publicClient'
import { INTENT_ACTIONS, stablecoinDomain } from './intentTypes'

const STORE_KEY = 'fw_relay_unsettled_v1'
/** Past this, an unsettled record has long expired on chain and says nothing anyone needs. */
const KEEP_MS = 7 * 24 * 3600 * 1000
const CHAIN_READ_DEADLINE_MS = 8000

const NONCE_ABI = parseAbi([
  'function authorizationState(address, bytes32) view returns (bool)',
  'function invalidateNonce(bytes32 nonce)',
])
const entrypoints = parseAbi(ENTRYPOINT_ABI)

export const signerOf = (intent) =>
  intent.authorization?.from ?? intent.params?.[INTENT_ACTIONS[intent.action]?.actorField] ?? null

/** The contract (or token) that records the nonce as used, or null when it cannot be named. */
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

/**
 * What the chain says. `used` true: it took effect (or its signer cancelled it). `dead`: unused at a
 * block past `validBefore`, so it never can. Anything unreadable is null/false, never a verdict.
 */
export async function readNonce(intent) {
  let timer
  try {
    const read = async () => {
      const block = await getPublicClient(intent.chainId).getBlock()
      const used = await readContract(intent.chainId, {
        address: nonceContract(intent),
        abi: NONCE_ABI,
        functionName: 'authorizationState',
        args: [signerOf(intent), intent.uniquenessMarker],
        blockNumber: block.number,
      })
      return { used: Boolean(used), dead: !used && block.timestamp > BigInt(intent.validBefore) }
    }
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('read deadline passed')), CHAIN_READ_DEADLINE_MS)
    })
    return await Promise.race([read(), deadline])
  } catch {
    return { used: null, dead: false }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One pass at settling an intent with no answer.
 *
 * @returns {Promise<{kind: 'done'|'accepted'|'not-sent'|'pending', txHash?: string, intentId?: string}>}
 *   `not-sent` is safe to replace with a fresh transaction: the gateway says it never submitted it,
 *   or it can no longer execute. `pending` is everything else.
 */
export async function findOut(intent, relayer) {
  const held = (await relayer?.lookupIntent?.(intent.chainId, intent.uniquenessMarker)) ?? null
  if (held?.state === 'accepted' && held.intentId) return { kind: 'accepted', intentId: held.intentId }
  const chain = await readNonce(intent)
  if (chain.used) return { kind: 'done', ...(held?.txHash ? { txHash: held.txHash } : {}) }
  if (held?.state === 'not_submitted' || chain.dead) return { kind: 'not-sent' }
  return { kind: 'pending' }
}

// --- which thing an intent acts on, and the unsettled records --------------------------------

/** What an action is about, so an unsettled claim on one wager does not hold up another. */
export function subjectOf(params = {}) {
  return String(params.wagerId ?? params.pool ?? params.voucherId ?? '').toLowerCase()
}

let memory = [] // the fallback when storage is unavailable

function load() {
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    return raw ? JSON.parse(raw) : []
  } catch {
    return memory
  }
}

function save(records) {
  memory = records
  try {
    if (records.length) window.localStorage.setItem(STORE_KEY, JSON.stringify(records))
    else window.localStorage.removeItem(STORE_KEY)
  } catch {
    /* storage full or blocked: this tab still remembers */
  }
}

export function rememberUnsettled(intent) {
  const cutoff = Date.now() - KEEP_MS
  save([...load().filter((r) => r.at > cutoff && r.intent.uniquenessMarker !== intent.uniquenessMarker), { at: Date.now(), intent }])
}

export function forgetUnsettled(intent) {
  save(load().filter((r) => r.intent.uniquenessMarker !== intent.uniquenessMarker))
}

export function findUnsettled({ chainId, action, subject, signer }) {
  const found = load().find(
    ({ intent }) =>
      intent.action === action &&
      intent.chainId === Number(chainId) &&
      subjectOf(intent.params) === subject &&
      (!signer || String(signerOf(intent)).toLowerCase() === signer.toLowerCase())
  )
  return found?.intent ?? null
}
