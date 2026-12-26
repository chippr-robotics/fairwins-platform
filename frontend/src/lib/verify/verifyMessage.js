/**
 * Message verification (Protect ▸ Verify) — does this address really stand behind this message?
 *
 * Verification returns one of THREE states, never two. The tempting binary (valid / invalid)
 * is dishonest here, because the ERC-1271 leg is a network read: an RPC timeout is not a
 * forged signature, and rendering one as the other would tell a member their counterparty
 * lied when in fact we could not look. So:
 *
 *   'valid'         we checked and the claim holds
 *   'invalid'       we checked and the claim does NOT hold — a definite negative
 *   'unverifiable'  we could not settle it (and we say what IS known)
 *
 * A negative is only reported when it is established: offline, that means malformed input; on
 * chain, it means the account itself declined or holds no code. A recovery that names somebody
 * else is NOT a negative on its own — the claimed address may be a contract whose owner is that
 * somebody, and an owner's signature is an ordinary 65-byte ECDSA signature.
 *
 * **`verifyMessage` is OFFLINE. It is synchronous and it cannot perform I/O.** Checking a
 * signature against a public key is pure arithmetic — recover the key from the signature, derive
 * the address, compare — and that is the whole of what most callers need. No provider is built, no
 * chain is named, nothing leaves the machine.
 *
 * A match proves control of the KEY. It proves control of the ACCOUNT only while the account still
 * honours that key, and arithmetic cannot say that (spec 126). So an offline match is `valid` and
 * also carries `canCheckOnChain`.
 *
 * The on-chain leg lives in `verifyOnChain`. For a match it reads the account's code: an account
 * whose key was retired holds code that says so. For everything else it exists because **a contract
 * account has no public key.** A passkey account (spec 041) or a Safe is a contract at an address; there
 * is no private key whose signature recovers to it, and what it produces is not a 65-byte ECDSA
 * signature but an envelope its own code interprets. Nothing about those bytes is self-validating,
 * so the only way to learn whether that account stands behind them is to ask it —
 * `isValidSignature(hashMessage(m), sig)` — on the one chain it lives on, where its owner set can
 * also change over time. That is not verifying a public key over the network; it is asking an
 * account that hasn't got one.
 *
 * So the two are deliberately separate functions rather than one with a flag: the offline answer
 * is complete on its own, and reaching for a network is a decision the caller makes explicitly
 * when the offline answer cannot settle the specific claim being made.
 */

import { classifyAccountCode } from '@fairwins/intent-types/account-code'
import { bytesToHex, encodeFunctionData, hashMessage } from 'viem'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { NETWORKS } from '../../config/networks'
import { getPublicClient } from '../chains/publicClient'
import { normalizeAbi } from '../chains/readContract'
import { getAddress } from '../evm/address'
// Spec 110 T028 — the split moved to `lib/evm/signature.js` so `lib/pools/gasless.js` uses the
// same one. Neither of viem's answers is right for it (the compact form is refused, and `v` comes
// back a bigint), so there must be exactly one place that gets it right.
import { splitSignature } from '../evm/signature'
import { SIGN_SCHEMES } from './signedMessage'

/** bytes4(keccak256("isValidSignature(bytes32,bytes)")) — the ONLY accepted success value. */
export const ERC1271_MAGIC = '0x1626ba7e'

const ERC1271_ABI = normalizeAbi([
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
])

export const VERIFY_STATUS = Object.freeze({
  VALID: 'valid',
  INVALID: 'invalid',
  UNVERIFIABLE: 'unverifiable',
})

/** Outcomes whose wording a status alone would get wrong. `verdictText.js` turns them into titles. */
export const VERDICT_CODE = Object.freeze({
  /** Offline: the claimed address's key made this signature. */
  KEY_MATCH: 'key-match',
  /** Offline, no address claimed: the key that made this signature is known. */
  SIGNER_FOUND: 'signer-found',
  /** On-chain: the key matches, and the account has retired it on that network. */
  KEY_RETIRED: 'key-retired',
  /** On-chain: the key matches, but the account could not be read. Not a negative. */
  KEY_UNREAD: 'key-unread',
  /** On-chain: the key matches, but the address is a contract account and it said no. */
  ACCOUNT_DECLINED: 'account-declined',
})

/** Strict lookup: `getNetwork()` would caption an unknown chain with the default network's name. */
const networkName = (chainId) =>
  chainId == null ? null : NETWORKS[Number(chainId)]?.name || `Chain ${chainId}`

/**
 * Valid `bytes`: 0x-prefixed hex of EVEN length.
 *
 * The even-length half is load-bearing, not pedantry. An odd-length string like `0x123` is not a
 * byte sequence, and handing one to `encodeFunctionData` throws `invalid BytesLike value` — which
 * would escape `checkErc1271` as a rejected promise and leave the member pressing Check with
 * nothing happening at all. Caught in review on #1163.
 *
 * Note that ethers' own `isHexString(value)` does NOT cover this: without an explicit length
 * argument it accepts `0x123` too. The length check has to be written out.
 */
const isHexBytes = (value) =>
  typeof value === 'string' && /^0x[0-9a-fA-F]*$/.test(value) && value.length % 2 === 0

const sameAddress = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase())

const TOP_BIT = 1n << 255n

/**
 * Recover the EIP-191 signer, or null when the bytes are not a recoverable ECDSA signature.
 * Never throws: a 900-byte WebAuthn envelope reaching here is expected, not exceptional.
 *
 * ON `@noble/curves` RATHER THAN viem, AND THAT IS THE WHOLE POINT (spec 110 T020). viem's
 * `verifyMessage` and `recoverAddress` are ASYNC; ethers' were synchronous. Swapping to them would
 * make this function — and `verifyMessage` above it — return a promise, which is exactly what the
 * spec-084 rule forbids: "verifyMessage is OFFLINE and SYNCHRONOUS … never make it async: the type
 * is what enforces it." The type is the guard that stops a network call being added to signature
 * arithmetic later, and an async signature removes it without anything failing. noble does the
 * recovery synchronously, so the guarantee stays a fact about the code rather than a comment.
 *
 * Checked against `ethers.verifyMessage` over 18 curated cases and a 300-case fuzz across both
 * signature encodings before the swap: identical answer every time, including the negatives.
 */
export function recoverPersonalSigner(message, signature) {
  try {
    const parts = splitSignature(signature)
    if (!parts) return null
    const sig = new secp256k1.Signature(BigInt(parts.r), BigInt(parts.s), parts.yParity)
    const digest = hashMessage(message, 'bytes')
    const publicKey = sig.recoverPublicKey(digest).toBytes(false).slice(1) // drop the 0x04 tag
    // `bytesToHex`, not `Buffer` — this runs in the browser, where Buffer does not exist.
    return getAddress(`0x${bytesToHex(keccak_256(publicKey)).slice(-40)}`)
  } catch {
    return null
  }
}

/** The read client for a chain, or why there is none. */
function resolveNode(chainId, provider) {
  if (chainId == null) return { node: null, reason: 'no-chain' }
  if (provider) return { node: provider, reason: null }
  try {
    const node = getPublicClient(Number(chainId))
    return node ? { node, reason: null } : { node: null, reason: 'no-provider' }
  } catch {
    return { node: null, reason: 'no-provider' }
  }
}

/**
 * One raw JSON-RPC read that must answer hex bytes: `{ bytes }`, or `{ reason }` when it did not.
 *
 * Raw `request`, not viem's `getCode`/`call`, for two reasons:
 *   - Both turn a reply with NO `result` into the same `undefined` they give for `0x`. A broken node
 *     would then say "no code", and a retired key would look live. Here only a real `0x` is `0x`.
 *   - `call` follows CCIP-Read: a contract could make this browser fetch a URL of its choosing. No
 *     account we support answers ERC-1271 that way, so such a revert is just a failed call.
 * The client is the same one, so endpoint choice, credentials, pacing and failover are unchanged.
 */
async function readBytes(node, method, params, failed) {
  let bytes
  try {
    bytes = await node.request({ method, params })
  } catch {
    return { reason: failed }
  }
  return isHexBytes(bytes) ? { bytes } : { reason: 'bad-answer' }
}

const readCode = (node, address) => readBytes(node, 'eth_getCode', [address, 'latest'], 'unreachable')

/**
 * Ask a contract account whether it stands behind the signature.
 *
 * Returns `{ answered: true, valid }` when the contract gave a verdict, or
 * `{ answered: false, reason }` when the chain could not be reached / has no route / the
 * address holds no code. Callers MUST NOT collapse `answered: false` into `valid: false` —
 * that is the whole point of the third state.
 */
export async function checkErc1271({ message, signature, address, chainId, provider }) {
  const { node, reason: noRoute } = resolveNode(chainId, provider)
  if (!node) return { answered: false, reason: noRoute }

  const data = encodeErc1271({ message, signature })
  if (!data) return { answered: true, valid: false, reason: 'malformed-signature' }

  // Each outcome below is a DIFFERENT answer to the member: `no-code` is a real negative, `no-answer`
  // is a broken account, and an unanswered read is not a verdict at all.
  const { bytes: code, reason: unread } = await readCode(node, address)
  if (unread) return { answered: false, reason: unread }
  // No code: the address is a plain account on this chain, so ERC-1271 does not apply. That IS
  // an answer — a definite "this account cannot have signed it that way" — and lets the caller
  // report a real negative instead of hiding behind "couldn't check".
  if (code === '0x') return { answered: true, valid: false, reason: 'no-code' }

  return callIsValidSignature(node, address, data)
}

/** Calldata for `isValidSignature`, or null when the signature is not a byte string. */
function encodeErc1271({ message, signature }) {
  // Encoding is guarded because `checkErc1271` is exported and can be called without going
  // through verifyMessage's input check. A malformed signature is a verdict input, never a crash.
  //
  // THE SHAPE CHECK IS EXPLICIT, AND IT HAS TO BE (spec 110). ethers' encoder REFUSED a malformed
  // `bytes` value — `0x123`, `0xZZ`, even `nothex` — and that refusal was what produced the
  // `malformed-signature` answer. viem's `encodeFunctionData` accepts all three and encodes
  // something, so without this guard the garbage would be put to the contract and whatever it
  // answered would be reported as a verdict on the member's signature. That is the one divergence
  // in this migration that fails toward a CONFIDENT WRONG ANSWER rather than toward reporting
  // less, which is why it is checked here instead of relied on from the library.
  try {
    if (!isHexBytes(signature)) return null
    return encodeFunctionData({
      abi: ERC1271_ABI,
      functionName: 'isValidSignature',
      args: [hashMessage(message), signature],
    })
  } catch {
    return null
  }
}

/** The ERC-1271 call itself, for an address already known to hold code. */
async function callIsValidSignature(node, address, data) {
  // A revert and a dead node are indistinguishable at this seam in the general case, and a dead node
  // must never read as a forged signature — so a failed call stays unverifiable rather than invalid.
  // (A reverting `isValidSignature` is itself a broken account, worth surfacing.)
  const { bytes: returned, reason } = await readBytes(node, 'eth_call', [{ to: address, data }, 'latest'], 'call-failed')
  if (reason) return { answered: false, reason }
  if (returned.length < 10) return { answered: true, valid: false, reason: 'no-answer' }
  return { answered: true, valid: returned.slice(0, 10).toLowerCase() === ERC1271_MAGIC }
}

/** Why nobody could answer. `network` is the name of the network the member chose. */
const unverifiableReason = (reason, network) =>
  ({
    'no-chain': 'No network was named, so the account could not be asked.',
    'no-provider': `No network route is configured for ${network}, so the account could not be asked.`,
    unreachable: `${network} could not be reached, so the account could not be asked. Try again.`,
    'bad-answer': `${network} did not give a usable answer about this account. Try again.`,
    'call-failed': `${network} could not answer for the account, so the signature could not be checked. Try again.`,
  })[reason] ?? 'The signature could not be checked.'

/**
 * Verify a claim — "`address` signed `message`, and here is the signature" — **entirely offline**.
 *
 * Synchronous by design: a function that cannot return a promise cannot await a network, so the
 * offline guarantee is enforced by the signature rather than promised in a comment.
 *
 * @param {object} args
 * @param {string} args.message    exact signed text — never normalized
 * @param {string} args.signature  0x-hex signature bytes
 * @param {string} [args.address]  the claimed signer; omit to just ask "who signed this?"
 * @returns {{status: string, method: string|null, signer: string|null, reason: string|null,
 *            code?: string, canCheckOnChain?: boolean}}
 *   `method` is how the verdict was reached ('eip191' | 'erc1271' | null).
 *   `signer` is the recovered address when ECDSA recovery worked — reported as FACT, including
 *   alongside outcomes that do not settle the claim, because "produced by 0xother" is the useful
 *   half of the answer.
 *   `code` names an outcome that needs its own wording (`VERDICT_CODE`).
 *   `canCheckOnChain` marks an outcome a network can add to: pass the same inputs plus a chain to
 *   `verifyOnChain`. On a `valid` match the open question is only whether the account still honours
 *   the key; the match itself is settled.
 */
export function verifyMessage({ message, signature, address = null }) {
  if (typeof message !== 'string') {
    return { status: VERIFY_STATUS.INVALID, method: null, signer: null, reason: 'There is no message to check.' }
  }
  if (!isHexBytes(signature) || signature.length < 4) {
    return {
      status: VERIFY_STATUS.INVALID,
      method: null,
      signer: null,
      reason: 'The signature is not valid hex — it should start with 0x and have an even number of digits.',
    }
  }

  let claimed = null
  if (address) {
    try {
      claimed = getAddress(address)
    } catch {
      return {
        status: VERIFY_STATUS.INVALID,
        method: null,
        signer: null,
        reason: 'The address to check is not a valid address.',
      }
    }
  }

  const recovered = recoverPersonalSigner(message, signature)

  // No claimed address: this is the "who signed this?" question, not a verdict on anyone.
  if (!claimed) {
    if (recovered) {
      return {
        status: VERIFY_STATUS.VALID,
        code: VERDICT_CODE.SIGNER_FOUND,
        method: SIGN_SCHEMES.EIP191,
        signer: recovered,
        reason: `This message was signed with the key of ${recovered}. To check that account on a network as well, enter its address above.`,
      }
    }
    return {
      status: VERIFY_STATUS.UNVERIFIABLE,
      method: null,
      signer: null,
      reason:
        'These bytes are not a recoverable wallet signature, so no signer can be named offline. Enter the address that is claimed to have signed, and that account can be asked directly.',
    }
  }

  if (recovered && sameAddress(recovered, claimed)) {
    return {
      status: VERIFY_STATUS.VALID,
      code: VERDICT_CODE.KEY_MATCH,
      method: SIGN_SCHEMES.EIP191,
      signer: recovered,
      canCheckOnChain: true,
      reason: `This message was signed with the key of ${recovered}. Whether the account still accepts that key is a separate question that only a network can answer. Checking it is optional.`,
    }
  }

  // The claim is not settled offline. Two shapes reach here and look identical from outside:
  //
  //   · the bytes recovered to somebody else — but the claimed address may be a CONTRACT whose
  //     owner is that somebody, and an owner's signature is an ordinary 65-byte ECDSA signature;
  //   · the bytes are not recoverable at all — which is what a contract account's envelope is.
  //
  // Neither can be turned into a negative here without asking the account itself. What we DO know
  // offline is stated as fact and returned as `signer`; `canCheckOnChain` says the caller can
  // settle it by naming a network. Promoting either shape to `invalid` on the strength of a
  // recovery mismatch is the confidently-wrong accusation this whole surface exists to avoid.
  return {
    status: VERIFY_STATUS.UNVERIFIABLE,
    method: null,
    signer: recovered,
    canCheckOnChain: true,
    reason: recovered
      ? `These bytes were produced by ${recovered} — that is certain, and it was established without a network. What is not certain is whether the address you entered is a smart contract account that accepts signatures from it; only that account can answer.`
      : 'These bytes are not a wallet signature, so no address can be recovered from them offline. If the address you entered is a smart contract account, it can be asked directly.',
  }
}

/**
 * A signature the claimed address's own key made: does the account still honour that key?
 *
 * The code is read ONCE. A retired account is refused without being asked: the key is off whatever
 * its code would say. Everything that stops us reading is `unverifiable`.
 */
async function verifyKeyOnChain({ message, signature, claimed, chainId, provider }) {
  const network = networkName(chainId)
  const base = { method: SIGN_SCHEMES.EIP191, signer: claimed, network }
  const signedWith = `This message was signed with the key of ${claimed}.`
  const unread = (reason) => ({
    ...base,
    status: VERIFY_STATUS.UNVERIFIABLE,
    code: VERDICT_CODE.KEY_UNREAD,
    method: null,
    canCheckOnChain: true,
    reason: `${unverifiableReason(reason, network)} What is still certain is that this message was signed with the key of ${claimed}.`,
  })

  const { node, reason: noRoute } = resolveNode(chainId, provider)
  if (!node) return unread(noRoute)

  const { bytes: code, reason: unreadable } = await readCode(node, claimed)
  if (unreadable) return unread(unreadable)
  const codeClass = classifyAccountCode(code)

  if (codeClass === 'retired') {
    return {
      ...base,
      status: VERIFY_STATUS.INVALID,
      code: VERDICT_CODE.KEY_RETIRED,
      reason: `${signedWith} On ${network}, that account has retired the key and no longer accepts signatures from it. Other networks can differ, and this check cannot tell when the message was signed.`,
    }
  }
  if (codeClass === 'none' || codeClass === 'delegated') {
    return {
      ...base,
      status: VERIFY_STATUS.VALID,
      reason: `${claimed} signed this message, and the account accepts this key on ${network}.`,
    }
  }

  // A contract account: the key does not count here, only what the account itself answers.
  const answer = await callIsValidSignature(node, claimed, encodeErc1271({ message, signature }))
  if (!answer.answered) return unread(answer.reason)
  if (answer.valid) {
    return { ...base, status: VERIFY_STATUS.VALID, method: SIGN_SCHEMES.ERC1271, reason: null }
  }
  return {
    ...base,
    status: VERIFY_STATUS.INVALID,
    code: VERDICT_CODE.ACCOUNT_DECLINED,
    method: SIGN_SCHEMES.ERC1271,
    reason: `${signedWith} On ${network}, that address is a contract account, and the account does not accept this signature.`,
  }
}

/**
 * The explicit escalation: ask the network about the claimed account.
 *
 * Separate from `verifyMessage` and never called by it. Reaching a network is a decision, not a
 * fallback — the caller has already been told what is knowable offline and is choosing to ask the
 * one party that can settle the rest. The answer is for the one chain named; `network` on the result
 * is that chain's name.
 *
 * @param {object} args  message, signature, address, chainId, and an optional provider seam
 */
export async function verifyOnChain({ message, signature, address, chainId, provider = null }) {
  let claimed
  try {
    claimed = getAddress(address)
  } catch {
    return {
      status: VERIFY_STATUS.INVALID,
      method: null,
      signer: null,
      reason: 'The address to check is not a valid address.',
    }
  }
  const recovered = recoverPersonalSigner(message, signature)
  if (sameAddress(recovered, claimed)) {
    return verifyKeyOnChain({ message, signature, claimed, chainId, provider })
  }

  const network = networkName(chainId)
  const onChain = await checkErc1271({ message, signature, address: claimed, chainId, provider })

  if (!onChain.answered) {
    // Could not ask. Still not a negative — an unreachable node says nothing about a signature.
    // The offline fact is repeated rather than dropped: this result REPLACES the offline one on
    // screen, and losing "produced by 0xB" to a network error would leave the member with less
    // than they had before they asked.
    const base = unverifiableReason(onChain.reason, network)
    return {
      status: VERIFY_STATUS.UNVERIFIABLE,
      method: null,
      signer: recovered,
      network,
      canCheckOnChain: true,
      reason: recovered
        ? `${base} What is still certain is that these bytes were produced by ${recovered}.`
        : base,
    }
  }
  if (onChain.valid) {
    return { status: VERIFY_STATUS.VALID, method: SIGN_SCHEMES.ERC1271, signer: recovered, network, reason: null }
  }

  // The account answered, so a definite negative is now available — which is exactly what the
  // member came here for when the offline result left the claim open.
  const plainAccount = onChain.reason === 'no-code'
  let reason
  if (plainAccount && recovered) {
    reason = `That address holds no contract on ${network}, so it is a plain account — and these bytes were produced by ${recovered}, not by it.`
  } else if (plainAccount) {
    reason = `These bytes are not a wallet signature, and that address holds no contract on ${network} — so nothing there could have signed this message.`
  } else {
    reason = `That account was asked directly on ${network}, and it does not accept this signature for this message.`
  }
  return {
    status: VERIFY_STATUS.INVALID,
    method: plainAccount ? SIGN_SCHEMES.EIP191 : SIGN_SCHEMES.ERC1271,
    signer: recovered,
    network,
    reason,
  }
}

/** Verify straight from a parsed document (`parseSignedMessage().doc`) — offline, like its base. */
export function verifySignedMessage(doc) {
  return verifyMessage({ message: doc.message, signature: doc.signature, address: doc.address })
}
