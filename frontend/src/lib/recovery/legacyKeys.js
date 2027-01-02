/**
 * Legacy key & word-list recovery (Recovery section).
 *
 * Many members arrive holding an *old* secret: a raw EOA private key, or a
 * BIP-39 word list (12/15/18/21/24 words) from a previous wallet. FairWins can
 * take custody of that secret ONLY on this device, encrypted at rest, and — the
 * important part — help the member move the funds off that legacy key onto a
 * modern passkey smart account, which is what the rest of the app protects.
 *
 * Security posture (mirrors the passkey blob approach in lib/passkey/prfKeys.js):
 *  - the raw secret is NEVER persisted in the clear and never leaves the device;
 *  - at rest it is wrapped with AES-GCM under a key stretched from a
 *    member-chosen passphrase (PBKDF2-SHA256), so localStorage alone is useless;
 *  - a wrong passphrase fails the AES-GCM tag — we never fall through to a
 *    different/empty secret.
 *
 * A legacy EOA is a liability, not a destination: the module makes "move the
 * funds to a smart account" the recommended follow-up, but it is OPTIONAL —
 * storing the key completes recovery on its own. When chosen, the move sweeps
 * ALL supported assets (native + supported ERC-20s), not just the native coin.
 *
 * ── THE CHAIN IS AN ARGUMENT (spec 110) ───────────────────────────────────────────────────────
 * Every function that touches a network takes `chainId` (with `client` as the injection point a
 * test or a caller holding its own client uses), not a provider object. That is the structural
 * point of issue #1552: `new Contract(address, abi, provider)` fused "which contract" with
 * "which chain", so a chain could only ever be the one the caller's provider happened to be on.
 * Reads go through the spec-069 route resolver; writes go through `signerForSecret`, which is an
 * ethers-SHAPED duck type over a viem local account — the callers of this module (the sweep, the
 * acting-account broker, `CustodyContext`) are unchanged by that, deliberately.
 *
 * TWO behaviours that the libraries do NOT share are load-bearing here and are handled at the
 * seams rather than restated per call site: the fee policy (`lib/chains/feeData.js`, divergence
 * 28 — viem's estimate is 1.2× base where ethers' was 2×, and it THROWS outright on a
 * legacy-priced chain like ETC/Mordor), and the revert contract (`lib/chains/ethersCompat.js`,
 * divergence 29 — `tx.wait()` must REJECT on a reverted receipt, or a failed transfer is recorded
 * as an asset that moved).
 */

import { encodeFunctionData, TransactionNotFoundError } from 'viem'
import { estimateL1Fee } from 'viem/op-stack'
import { isAddress } from '../evm/address'
import { isValidMnemonic } from '../evm/mnemonic'
import { formatUnits } from '../evm/units'
import { getPublicClient } from '../chains/publicClient'
import { normalizeAbi } from '../chains/readContract'
import { estimateFeeData } from '../chains/feeData'
import { localAccount, localKeySigner } from '../chains/localKeySigner'
import { getPortfolioRegistry } from '../../config/assetTaxonomy'
import { TRANSFER_ABI } from '../transfer/eip3009Transfer'
import { loadLegacyRecoveredKeys, saveLegacyRecoveredKeys } from './legacyRecoveredKeysStore'
import { getAssertion } from '../passkey/credentials'
import { prfSalt, EncryptionUnavailable, requirePrfHere } from '../passkey/prfKeys'
import { incompleteOutcomeMessage, OUTCOME_KIND, readReceiptOutcome } from '../chains/receiptOutcome'
import { endpointAnswerOf, isReplacementRefusal } from '../chains/broadcastOutcome'
import { waitForReceipt } from '../chains/ethersCompat'

// PBKDF2 work factor. OWASP's 2023 floor for PBKDF2-HMAC-SHA256 is 600k; we sit
// above it. Stored per-entry so a future bump stays backward-compatible.
export const PBKDF2_ITERATIONS = 650000
const MIN_PASSPHRASE_LEN = 8

// HKDF context for the biometric (passkey-PRF) wrapping key. Distinct from the
// spec-041 master-seed KEK info ('fairwins-kek-v1') so the same PRF output can
// never derive both keys — domain separation.
const LEGACY_PRF_KEK_INFO = new TextEncoder().encode('fairwins-legacy-kek-v1')

// BIP-39 word lists come in these lengths only.
const VALID_WORD_COUNTS = [12, 15, 18, 21, 24]
const PRIVATE_KEY_RE = /^0x[0-9a-fA-F]{64}$/

const subtleOf = (deps = {}) => deps.subtle ?? globalThis.crypto?.subtle
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))
const toB64 = (u8) => btoa(String.fromCharCode(...u8))
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

/**
 * Classify a pasted secret without persisting anything. Recognizes a raw
 * private key (64 hex chars, optional 0x) or a valid BIP-39 mnemonic, and
 * returns the address it controls so the member can confirm it's the right one
 * before we ever store it.
 *
 * @param {string} input
 * @returns {{ kind: 'privateKey'|'mnemonic', address: string, secret: string, wordCount: number }
 *          | { kind: 'empty'|'invalid' }}
 */
export function classifySecret(input) {
  const raw = (input || '').trim()
  if (!raw) return { kind: 'empty' }

  // Private key — accept with or without the 0x prefix.
  const hex = raw.startsWith('0x') ? raw : `0x${raw}`
  if (PRIVATE_KEY_RE.test(hex)) {
    try {
      const address = localAccount({ kind: 'privateKey', secret: hex }).address
      return { kind: 'privateKey', address, secret: hex.toLowerCase(), wordCount: 0 }
    } catch {
      /* not a usable key — fall through to invalid */
    }
  }

  // Word list — normalize whitespace/case the way BIP-39 expects.
  const words = raw.split(/\s+/).filter(Boolean)
  if (VALID_WORD_COUNTS.includes(words.length)) {
    const phrase = words.join(' ').toLowerCase()
    try {
      // Spec 110 — the seam, NOT `ethers.Mnemonic.isValidMnemonic`, and never dropped as
      // redundant. This gate is what stops viem's `mnemonicToAccount` deriving a real, plausible
      // address from a phrase with one mistyped word (divergence h, measured): the member would be
      // shown an address, told the import worked, and find an empty account while their actual
      // funds sit somewhere they were never shown.
      if (isValidMnemonic(phrase)) {
        const address = localAccount({ kind: 'mnemonic', secret: phrase }).address
        return { kind: 'mnemonic', address, secret: phrase, wordCount: words.length }
      }
    } catch {
      /* invalid checksum / word — fall through */
    }
  }

  return { kind: 'invalid' }
}

/**
 * The address a secret controls — derivation only, no chain, no network.
 *
 * Spec 110: `mnemonicToAccount`/`privateKeyToAccount` derive at m/44'/60'/0'/0/0, the same path
 * `ethers.HDNodeWallet.fromPhrase` and `new ethers.Wallet` did. That equality is the one thing
 * here a member cannot survive being wrong about — a different address is their funds pointed
 * somewhere they were never shown — so it is proven over generated phrases and keys rather than
 * read off the documentation (`src/test/recovery/derivationParity.test.js`).
 */
export function addressFromSecret({ kind, secret }) {
  return localAccount({ kind, secret }).address
}

/**
 * An ethers-shaped signer for a legacy secret on a NAMED chain, assigning its OWN nonces.
 *
 * The nonce discipline is the reason this is not a bare account. A signer that asks the node for
 * its nonce on every send can be handed the SAME one twice when the first transaction mines
 * inside a cache window or a failover pool answers from a node that has not caught up — approve
 * then pay, or a sweep's consecutive transfers — and the second is refused "Nonce too low". The
 * spec-098 recovered-account purchase failed exactly that way in CI, with no nonce lookup at all
 * between the approve receipt and the failed pay.
 *
 * That used to be an `ethers.NonceManager` subclass, and it is now the nonce manager in
 * `lib/chains/localKeySigner.js` — viem's, with the ZERO case closed, because viem's own
 * stale-read guard is written `previousNonce > 0` and a never-used recovered account is exactly
 * the account that falls through it (divergence 30; the behaviours are pinned by test, because
 * "the library does this" is a claim about a version). A caller that numbers its own
 * transactions (the multi-asset sweep) is passed through untouched: viem bypasses the manager
 * entirely when an explicit nonce is given.
 *
 * @param {{kind: 'mnemonic'|'privateKey', secret: string}} classified
 * @param {{chainId?: number, client?: import('viem').PublicClient}} [route]
 * @returns {object|null} the ethers duck type, or null when the chain has no RPC route
 */
export function signerForSecret({ kind, secret }, { chainId, client } = {}) {
  const account = localAccount({ kind, secret }, { managed: true })
  return localKeySigner({ account, chainId, client })
}

async function deriveWrapKey(passphrase, salt, iterations, subtle) {
  const baseKey = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/**
 * Encrypt a classified secret at rest under a passphrase-derived key. The
 * returned entry is a plain JSON blob safe to keep in localStorage — it reveals
 * the address (so the member can recognize it) but nothing about the secret.
 *
 * @returns {Promise<object>} vault entry
 */
export async function encryptLegacySecret({ secret, kind, address, passphrase, deps = {} }) {
  if (!secret) throw new Error('Nothing to encrypt.')
  if (!passphrase || passphrase.length < MIN_PASSPHRASE_LEN) {
    throw new Error(`Choose a passphrase of at least ${MIN_PASSPHRASE_LEN} characters.`)
  }
  const subtle = subtleOf(deps)
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveWrapKey(passphrase, salt, PBKDF2_ITERATIONS, subtle)
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret)))
  return {
    v: 1,
    kind,
    address,
    salt: toB64(salt),
    iv: toB64(iv),
    ct: toB64(ct),
    iterations: PBKDF2_ITERATIONS,
    importedAt: deps.now ?? Date.now(),
  }
}

/**
 * Recover the raw secret from a vault entry. A wrong passphrase (or a tampered
 * blob) fails the AES-GCM tag and raises — we never return partial/other data.
 *
 * @returns {Promise<string>} the private key (0x…) or mnemonic phrase
 */
export async function decryptLegacySecret({ entry, passphrase, deps = {} }) {
  if (!entry) throw new Error('No stored key to unlock.')
  const subtle = subtleOf(deps)
  const salt = fromB64(entry.salt)
  const iv = fromB64(entry.iv)
  const key = await deriveWrapKey(passphrase, salt, entry.iterations ?? PBKDF2_ITERATIONS, subtle)
  try {
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv }, key, fromB64(entry.ct))
    return new TextDecoder().decode(pt)
  } catch {
    throw new Error('That passphrase did not unlock this key. Check it and try again.')
  }
}

// Derive an AES-GCM wrapping key from a passkey PRF assertion output (biometric).
async function kekFromPrfOutput(prfOutput, subtle) {
  const ikm = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: LEGACY_PRF_KEK_INFO },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

async function runPrfAssertion(credentialId, deps) {
  requirePrfHere()
  const assertion = await (deps.getAssertion ?? getAssertion)({
    challenge: randomBytes(32),
    credentialId,
    prfSalt: (deps.prfSalt ?? prfSalt)(),
    deps: deps.assertionDeps,
  })
  if (!assertion?.prfOutput) {
    throw new EncryptionUnavailable('this passkey/authenticator cannot derive biometric key material (PRF unsupported)')
  }
  return assertion.prfOutput
}

/**
 * Encrypt a classified secret at rest under a BIOMETRIC (passkey-PRF) key — no
 * passphrase. One WebAuthn assertion (Face/Touch ID) yields the PRF output; the
 * secret is wrapped under an AES-GCM key derived from it. Unlockable only by the
 * same passkey on this account, so a stolen blob is useless without the device's
 * biometric. The returned entry records `protection:'passkey'` + the credential
 * id so unlock knows which ceremony to run.
 *
 * @returns {Promise<object>} vault entry (v2, passkey-protected)
 */
export async function encryptLegacySecretWithPasskey({ secret, kind, address, credentialId, deps = {} }) {
  if (!secret) throw new Error('Nothing to encrypt.')
  if (!credentialId) throw new EncryptionUnavailable('no passkey is available on this device to protect the key')
  const subtle = subtleOf(deps)
  const prfOutput = await runPrfAssertion(credentialId, deps)
  const key = await kekFromPrfOutput(prfOutput, subtle)
  const iv = randomBytes(12)
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret)))
  return {
    v: 2,
    protection: 'passkey',
    kind,
    address,
    credentialId,
    iv: toB64(iv),
    ct: toB64(ct),
    importedAt: deps.now ?? Date.now(),
  }
}

/** Recover a biometric-protected secret (one WebAuthn assertion). Fails closed. */
export async function decryptLegacySecretWithPasskey({ entry, deps = {} }) {
  if (!entry?.credentialId) throw new Error('This stored key is missing its passkey reference.')
  const subtle = subtleOf(deps)
  const prfOutput = await runPrfAssertion(entry.credentialId, deps)
  const key = await kekFromPrfOutput(prfOutput, subtle)
  try {
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(entry.iv) }, key, fromB64(entry.ct))
    return new TextDecoder().decode(pt)
  } catch {
    throw new Error('Biometric unlock did not recover this key on this device.')
  }
}

/**
 * Unified unlock: recover the raw secret from a vault entry regardless of how it
 * was protected. Passkey entries run a biometric assertion (no passphrase);
 * passphrase entries need `passphrase`. Callers that sign as a legacy account use
 * this so the unlock method is transparent to them.
 */
export async function unlockLegacySecret({ entry, passphrase, deps = {} }) {
  if (entry?.protection === 'passkey') return decryptLegacySecretWithPasskey({ entry, deps })
  return decryptLegacySecret({ entry, passphrase, deps })
}

/**
 * Unlock a stored recovered account into a live signer on a NAMED chain, so the app can "act as"
 * that account (spec 062 follow-up). The secret is decrypted (biometric or passphrase) into a
 * signer and returned; the caller holds it in memory only for the session and never persists it.
 *
 * Raises rather than returning null when the chain has no route: a caller handed `null` here
 * would report "unlocked" and fail at the first send, and the member has just proved who they are.
 *
 * @returns {Promise<object>} an ethers-shaped signer (see `signerForSecret`)
 */
export async function unlockLegacyAccount({ entry, passphrase, chainId, client, deps = {} }) {
  const secret = await unlockLegacySecret({ entry, passphrase, deps })
  const signer = signerForSecret({ kind: entry.kind, secret }, { chainId, client })
  if (!signer) throw new Error('There is no network connection to this chain, so this account cannot sign here.')
  return signer
}

/**
 * Per-account, device-local vault of encrypted legacy keys, keyed by lowercased
 * address so a given legacy account is stored once. Backed by the same
 * per-account storage the spec-032 backup reads (legacyRecoveredKeysStore), so
 * recovered accounts ride the encrypted backup — the CRUD facade and the backup
 * domain share one source of truth. `deps.load`/`deps.save` are injectable for
 * tests.
 *
 * @param {string} account - the signed-in account that owns this vault
 * @param {{ load?: Function, save?: Function }} [deps]
 */
export function legacyKeyVault(account, deps = {}) {
  const load = deps.load ?? loadLegacyRecoveredKeys
  const save = deps.save ?? saveLegacyRecoveredKeys
  const read = () => load(account)
  const write = (all) => save(account, all)
  return {
    list() {
      return Object.values(read()).sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0))
    },
    get(address) {
      return read()[String(address).toLowerCase()] ?? null
    },
    has(address) {
      return Boolean(this.get(address))
    },
    set(entry) {
      const all = read()
      all[String(entry.address).toLowerCase()] = entry
      write(all)
    },
    delete(address) {
      const all = read()
      delete all[String(address).toLowerCase()]
      write(all)
    },
  }
}

// The coin transfer's gas limit is padded by 20%: a contract's receive code can cost a little more
// when it runs than when it was estimated. What is not used stays on the legacy key.
const GAS_BUFFER_NUM = 12n
const GAS_BUFFER_DEN = 10n
const TRANSFER_GAS_LIMIT = 21000n

/*
 * The most gas a token transfer may be signed with. A plain transfer uses 30k to 150k, so an
 * estimate above this is not a transfer's estimate, and the leg is refused rather than signed.
 * Arbitrum counts the cost of posting to Ethereum as gas, so the same transfer can honestly read
 * in the millions there, at a much lower price for each unit.
 */
const TOKEN_TRANSFER_GAS_CEILING = 500_000n
const TOKEN_TRANSFER_GAS_CEILING_BY_CHAIN = { 42161: 5_000_000n }

/*
 * The same for sending coin. An ordinary address takes exactly 21,000. A contract also runs its
 * receive code: a passkey account is a proxy that accepts coin and does nothing else, so it needs
 * only a few thousand more. 100,000 leaves room for a contract that also writes a record or two.
 * Arbitrum gets the same tenfold allowance as above.
 */
const COIN_TRANSFER_GAS_CEILING = 100_000n
const COIN_TRANSFER_GAS_CEILING_BY_CHAIN = { 42161: 1_000_000n }

// The one chain here where sending coin to an ordinary address is not 21,000 gas: its gas also pays
// for posting to Ethereum. So the amount always has to be asked for.
const ARBITRUM = 42161

/*
 * Optimism and Base take a second fee for posting the transaction to Ethereum. It comes out of the
 * sender's coin on top of gas times price, and no field of the transaction limits it. `NETWORKS`
 * does not say which chains work this way, so they are named here.
 */
const OP_STACK_CHAINS = new Set([10, 8453])
const OP_GAS_PRICE_ORACLE = '0x420000000000000000000000000000000000000F'

/*
 * The margin on that fee. It is charged at the price when the transaction is included, and it
 * follows Ethereum's base fee, which can rise 12.5% per block: half as much again covers three
 * Ethereum blocks in a row. What is not charged stays on the legacy key.
 */
const L1_FEE_NUM = 3n
const L1_FEE_DEN = 2n

/*
 * How far a transfer's network fee may rise above the estimate the member saw: half as much again.
 * A base fee can rise at most 12.5% per block, so this covers three full blocks in a row between
 * the estimate and the signature. It is not a hidden allowance: the panel shows the resulting limit.
 */
const FEE_LIMIT_NUM = 3n
const FEE_LIMIT_DEN = 2n
const feeLimitFor = (fee) => (fee * FEE_LIMIT_NUM) / FEE_LIMIT_DEN

// Minimal ABI for reading an arbitrary account's ERC-20 balance. Normalised once, at module
// scope, because `normalizeAbi` caches on the array's identity.
const BALANCE_OF_ABI = normalizeAbi(['function balanceOf(address) view returns (uint256)'])
const TRANSFER_CALL_ABI = normalizeAbi(TRANSFER_ABI)

/*
 * Why an asset was not sent, as a code, so that no surface has to read a sentence to find out. It is
 * the `reason` of a `skipped` or `failed` outcome, and the `blocked` of a quoted holding.
 */
export const NOT_SENT = {
  EMPTY: 'empty', // read as zero when its turn came, so nothing was left behind
  BELOW_FEE: 'below-fee', // the coin does not cover the network fee
  UNREAD: 'unread', // the balance could not be read
  NO_FEE: 'no-fee', // no usable network fee, when quoted or when sent
  FEE_ABOVE_LIMIT: 'fee-above-limit', // the fee rose above what the member was shown
  GAS_TOO_HIGH: 'gas-too-high', // the gas estimate is above the ceiling
  GONE: 'gone', // the quote showed a balance, and it was read as zero when the sweep started
  NOT_TRIED: 'not-tried', // an earlier transfer is not confirmed, so this one was not signed
  FAILED: 'failed', // anything else: refused by the node, or reverted
}

/** An error this module raises on purpose. Not `reason`: ethers puts a contract's own words there. */
const refusal = (notSent, message) => Object.assign(new Error(message), { notSent })

/**
 * The fee fields a transaction must CARRY so it is priced exactly as the reserve set aside for
 * it was sized — never left to be read again during populate, where a tick up in the price turns
 * `value + gas <= balance` from an identity into a refusal.
 *
 * With no fee reported (price 0) there is nothing to pin, and a blank fee is one the node fills in
 * with any number it likes. So that is refused before anything is signed. A chain that prices in
 * legacy `gasPrice` must NOT be handed `maxFeePerGas` — the node would reject a type-2 transaction
 * it cannot price.
 *
 * @param {bigint} price - max fee per gas (or the legacy gas price)
 * @param {bigint|null} priority - the tip, or null on a legacy-priced chain
 */
export function pinnedFeeFields(price, priority) {
  if (price === 0n) {
    throw refusal(NOT_SENT.NO_FEE, 'The network did not say what its fee is, so nothing has been sent. Try again in a moment.')
  }
  if (priority == null) return { gasPrice: price }
  return { maxFeePerGas: price, maxPriorityFeePerGas: priority > price ? price : priority }
}

/**
 * The gas limit for one token transfer: the node's estimate, refused above the ceiling.
 *
 * The estimate is taken here and pinned on the transaction. Left blank, the node would fill the
 * limit in with any number, and that gas is paid from the coin the sweep still has to move.
 */
async function tokenTransferGas(client, { from, token, data, chainId }) {
  const gas = await client.estimateGas({ account: from, to: token, data })
  const ceiling = TOKEN_TRANSFER_GAS_CEILING_BY_CHAIN[Number(chainId)] ?? TOKEN_TRANSFER_GAS_CEILING
  if (gas > ceiling) {
    throw refusal(
      NOT_SENT.GAS_TOO_HIGH,
      'The network asked for far more gas than a token transfer needs, so nothing has been sent for this asset. Check the RPC endpoint in Network settings, then try again.',
    )
  }
  return gas
}

/**
 * What to set aside for the Ethereum data fee of one transfer, margin included. 0 on a chain that
 * has none, without asking. Throws when the chain has one and did not say what it is.
 *
 * viem serialises the transaction and asks the chain's own price oracle. It puts typical values in
 * for the nonce, gas and price, which change the size by a few bytes; the margin covers that.
 */
async function l1DataFee(client, { from, to, value, data, chainId }) {
  if (!OP_STACK_CHAINS.has(Number(chainId))) return 0n
  let fee
  try {
    fee = await estimateL1Fee(client, { account: from, to, value, data, gasPriceOracleAddress: OP_GAS_PRICE_ORACLE })
  } catch {
    throw refusal(
      NOT_SENT.NO_FEE,
      'The network did not say what it charges to post this transfer to Ethereum, so nothing has been sent for this asset. Check balances again.',
    )
  }
  return (fee * L1_FEE_NUM) / L1_FEE_DEN
}

/**
 * Re-read the fee, and never come back with LESS than the floor already reserved.
 *
 * Every leg pays out of the same coin balance, so a fee that climbs mid-sweep has to be picked up
 * by the legs behind it; a fee that falls is not a reason to cut the margin the member was quoted.
 * Monotone by construction, so the schedule the sweep pins is the highest price it has seen.
 */
async function raisedFeeSchedule(client, price, priority) {
  try {
    const fresh = await estimateFeeData(client)
    const freshPrice = fresh?.maxFeePerGas ?? fresh?.gasPrice ?? 0n
    if (freshPrice > price) {
      return {
        price: freshPrice,
        priority: fresh?.maxFeePerGas != null ? (fresh.maxPriorityFeePerGas ?? 0n) : null,
      }
    }
  } catch {
    /* fee unavailable — the floor stands, which is strictly safer than guessing lower */
  }
  return { price, priority }
}

const asBigInt = (v) => {
  try {
    return v == null ? null : BigInt(v)
  } catch {
    return null
  }
}

/**
 * What one broadcast leg actually took out of the coin balance.
 *
 * Preferred order is receipt (a fact) → the limit the transaction carried at the pinned price (an
 * upper bound) → nothing. Never guessed upward from thin air: this figure is only ever used
 * alongside a live balance read, and the SMALLER of the two is what the coin leg is sized from,
 * so an unknowable cost degrades to trusting the read rather than to inventing a number.
 *
 * The Ethereum data fee is on top: the receipt's figure, or else what was set aside for it.
 */
function coinSpentBy(tx, receipt, price, l1Reserve) {
  const l1Fee = asBigInt(receipt?.l1Fee) ?? l1Reserve
  const fee = asBigInt(receipt?.fee)
  if (fee != null) return fee + l1Fee
  const gasUsed = asBigInt(receipt?.gasUsed)
  const paid = asBigInt(receipt?.gasPrice ?? receipt?.effectiveGasPrice)
  if (gasUsed != null && paid != null) return gasUsed * paid + l1Fee
  const limit = asBigInt(tx?.gasLimit)
  if (limit != null) return limit * price + l1Fee
  return l1Fee
}

/**
 * The node's own words, wherever the library put them.
 *
 * Both libraries bury them, differently, and neither surfaces them in `message` alone. ethers
 * raised `could not coalesce error` whenever a JSON-RPC failure matched none of the shapes it
 * knew — which includes Hardhat's insufficient-funds message, because that message does not
 * contain the string "insufficient funds" — and attached the original under `info.error`. viem
 * keeps them in `details` and nests the raw `RpcRequestError` under `cause`, sometimes two deep,
 * while `message` is a multi-line block with the whole request echoed into it. Reaching for the
 * node's sentence is the difference between telling a member their coin could not cover the fee
 * and telling them nothing they can act on.
 */
function nodeMessageOf(e) {
  for (let err = e, depth = 0; err && depth < 6; err = err.cause, depth += 1) {
    const words = err.details ?? err.info?.error?.message ?? err.error?.message ?? err.info?.message
    if (typeof words === 'string' && words.trim()) return words.trim()
  }
  return null
}

/** viem's `message` is a multi-line block; its first line is the sentence, the rest is the dump. */
const firstLine = (text) => String(text).split('\n')[0].trim()

/**
 * A stable, honest reason for a per-asset failure, as a sentence and a `NOT_SENT` code. Never surfaces the library's own
 * `could not coalesce error` placeholder, which names no cause a member (or a CI log) can act on.
 *
 * Too little coin is the one case that has to be read out of the node's words: nodes answer it with
 * the same code as every other refusal.
 *
 * @returns {{ reason: string, error: string }}
 */
function readTransferFailure(e) {
  const failed = (error) => ({ reason: e?.notSent ?? NOT_SENT.FAILED, error })
  const node = nodeMessageOf(e)
  const raw = e?.reason || e?.shortMessage || (e?.message ? firstLine(e.message) : '')
  const both = `${raw} ${node ?? ''}`
  // The last two alternatives are viem's own wording for the same condition — its
  // `InsufficientFundsError` says "exceeds the balance of the account", and a send it could not
  // even price says the total cost exceeds it. Same fact, different sentence.
  if (/insufficient funds|enough funds|max upfront cost|gas \* price \+ value|exceeds the balance|exceeds transaction sender account balance/i.test(both)) {
    return { reason: e?.notSent ?? NOT_SENT.BELOW_FEE, error: 'Not enough coin left to cover this transfer and its network fee.' }
  }
  if (/could not coalesce/i.test(raw)) {
    return failed(node || 'The network refused this transfer without saying why.')
  }
  return failed(raw || node || 'The transfer did not go through.')
}

/** The sentence alone. */
export const describeTransferFailure = (e) => readTransferFailure(e).error

/**
 * Diagnostics for a per-asset outcome: enough to answer "by how much did it miss?" from a CI log
 * alone. Decimal strings so a bigint survives structured cloning and JSON. Balances and fees
 * only — NEVER key material, never the secret, never the mnemonic. A figure that is not known is
 * left out.
 */
const outcomeDetail = ({ gasPrice, gasLimit, reserve, balance, coinBalance }) => {
  const detail = {
    gasPrice: String(gasPrice),
    ...(reserve != null && { reserve: String(reserve) }),
    balance: String(balance),
    ...(coinBalance != null && { coinBalance: String(coinBalance) }),
  }
  if (gasLimit != null) detail.gasLimit = String(gasLimit)
  return detail
}

const isSameAsset = (a, b) => a?.kind === b.kind && a.address === b.address

/** The platform-supported fungible assets on a chain (native + ERC-20; NFTs excluded). */
export function supportedAssetsForChain(chainId, registry) {
  const all = registry ?? getPortfolioRegistry(chainId)
  return (all || []).filter((a) => a && (a.kind === 'native' || a.kind === 'erc20'))
}

/**
 * The balance of every supported asset, ERC-20s first and the coin last (it pays the fees).
 *
 * `balance` is null for an asset whose balance could not be read. That is not a zero.
 */
async function readBalances({ client, from, chainId, registry }) {
  const assets = supportedAssetsForChain(chainId, registry)
  const reads = await Promise.all(
    assets.map(async (asset) => {
      try {
        if (asset.kind === 'native') {
          return { asset, balance: await client.getBalance({ address: from }) }
        }
        return {
          asset,
          balance: await client.readContract({
            address: asset.address,
            abi: BALANCE_OF_ABI,
            functionName: 'balanceOf',
            args: [from],
          }),
        }
      } catch {
        return { asset, balance: null }
      }
    })
  )
  return [...reads.filter((h) => h.asset.kind === 'erc20'), ...reads.filter((h) => h.asset.kind === 'native')]
}

/**
 * The gas limit for sending coin to `to`, padded by 20%. Throws rather than guess.
 *
 * An address with no code takes exactly 21,000, so nothing is estimated. A contract, a passkey
 * account included, runs code of its own, so only the network's estimate will do.
 */
async function coinTransferGas(client, { from, to, chainId }) {
  if (!to) throw new Error('Choose a destination to see the network fee.')
  const needsEstimate = Number(chainId) === ARBITRUM || (await hasCode(client, to))
  let gas = TRANSFER_GAS_LIMIT
  if (needsEstimate) {
    try {
      gas = await client.estimateGas({ account: from, to, value: 1n })
    } catch {
      throw refusal(
        NOT_SENT.NO_FEE,
        'The network could not work out the gas for this transfer. The destination may not accept it. Nothing has been sent for this asset. Check balances again.',
      )
    }
  }
  const ceiling = COIN_TRANSFER_GAS_CEILING_BY_CHAIN[Number(chainId)] ?? COIN_TRANSFER_GAS_CEILING
  if (gas > ceiling) {
    throw refusal(
      NOT_SENT.GAS_TOO_HIGH,
      'The network asked for far more gas than sending coin needs, so nothing has been sent for this asset. Check the RPC endpoint in Network settings, then try again.',
    )
  }
  return (gas * GAS_BUFFER_NUM) / GAS_BUFFER_DEN
}

async function hasCode(client, address) {
  try {
    // viem answers undefined for an address with no code.
    return (await client.getCode({ address })) !== undefined
  } catch {
    throw refusal(
      NOT_SENT.NO_FEE,
      'The network could not say whether the destination is a contract, so nothing has been sent for this asset. Check balances again.',
    )
  }
}

const transferData = (to, amount) =>
  encodeFunctionData({ abi: TRANSFER_CALL_ABI, functionName: 'transfer', args: [to, amount] })

/**
 * Quote a full-portfolio sweep: every supported asset the legacy account holds on the chain, and
 * the network fee of moving each one to `to`. Read-only — no signing.
 *
 * This is what the member is shown, and `sweepAllAssets` takes it back as `quoted`: no transfer is
 * signed for more than its `feeLimit` here. `fee` and `feeLimit` are null where the network gave no
 * usable fee, and that asset will not be sent. On Optimism and Base both include the Ethereum data
 * fee. `unread` is the assets whose balance could not be read: they are not sent either, and
 * `hasNative` is null when the coin is one of them. `hasL1DataFee` says that part of each fee is set
 * when the transaction is included, so the final fee can be above the limit.
 *
 * `blocked` says why an asset cannot be sent as things stand: `NOT_SENT.NO_FEE`, or
 * `NOT_SENT.BELOW_FEE` when the coin left after the fees of the assets before it, in the order the
 * sweep sends, does not cover its own. Those fees are estimates and usually come out lower, so the
 * sweep still tries. It is null for an asset that can go, and for a token when the coin balance could
 * not be read.
 *
 * @returns {Promise<{ from: string, to: string|null, chainId: number|undefined,
 *   holdings: Array<{ asset: object, balance: bigint, fee: bigint|null, feeLimit: bigint|null,
 *     blocked: string|null }>,
 *   unread: object[], networkFee: bigint, networkFeeLimit: bigint,
 *   nativeGasReserve: bigint|null, nativeGasLimit: bigint|null, gasPrice: bigint,
 *   maxPriorityFeePerGas: bigint|null, hasNative: boolean|null,
 *   hasL1DataFee: boolean }>}
 */
export async function quoteAllAssets({ kind, secret, chainId, client, registry, to }) {
  const publicClient = client ?? getPublicClient(chainId)
  if (!publicClient) throw new Error('No network connection to read balances.')
  const from = addressFromSecret({ kind, secret })
  const chain = chainId ?? publicClient.chain?.id
  const reads = await readBalances({ client: publicClient, from, chainId, registry })
  const held = reads.filter((h) => h.balance)
  const unread = reads.filter((h) => h.balance == null).map((h) => h.asset)
  const destination = to && isAddress(to) ? to : null

  const [feeData, nativeGasLimit] = await Promise.all([
    estimateFeeData(publicClient),
    coinTransferGas(publicClient, { from, to: destination, chainId: chain }).catch(() => null),
  ])
  const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n
  // The tip that goes with that price, or null on a chain that priced in legacy `gasPrice`.
  const maxPriorityFeePerGas =
    feeData.maxFeePerGas != null ? (feeData.maxPriorityFeePerGas ?? 0n) : null

  const feeFor = async ({ asset, balance }) => {
    if (!destination || gasPrice === 0n) return null
    const isCoin = asset.kind === 'native'
    if (isCoin && nativeGasLimit == null) return null
    const tx = isCoin ? { to: destination, value: balance } : { to: asset.address, data: transferData(destination, balance) }
    try {
      const [gas, l1Fee] = await Promise.all([
        isCoin ? nativeGasLimit : tokenTransferGas(publicClient, { from, token: tx.to, data: tx.data, chainId: chain }),
        l1DataFee(publicClient, { from, ...tx, chainId: chain }),
      ])
      // The node checks a token's fee without the margin on the data fee, so neither does `least`.
      return { fee: gas * gasPrice + l1Fee, least: gas * gasPrice + (l1Fee * L1_FEE_DEN) / L1_FEE_NUM }
    } catch {
      return null
    }
  }
  const coinUnread = unread.some((a) => a.kind === 'native')
  let coinLeft = coinUnread ? null : (held.find((h) => h.asset.kind === 'native')?.balance ?? 0n)
  const fees = await Promise.all(held.map(feeFor))
  const holdings = held.map((holding, i) => {
    const priced = fees[i]
    if (!priced) return { ...holding, fee: null, feeLimit: null, blocked: NOT_SENT.NO_FEE }
    const { fee, least } = priced
    // The coin is sent less its own fee, so it needs more than the fee. A token needs the fee covered.
    const short = coinLeft != null && (holding.asset.kind === 'native' ? coinLeft <= fee : coinLeft < least)
    if (coinLeft != null && !short) coinLeft -= least
    return { ...holding, fee, feeLimit: feeLimitFor(fee), blocked: short ? NOT_SENT.BELOW_FEE : null }
  })
  const coin = holdings.find((h) => h.asset.kind === 'native')

  return {
    from,
    to: destination,
    chainId: chain,
    holdings,
    unread,
    networkFee: holdings.reduce((sum, h) => sum + (h.fee ?? 0n), 0n),
    networkFeeLimit: holdings.reduce((sum, h) => sum + (h.feeLimit ?? 0n), 0n),
    nativeGasReserve: coin?.fee ?? null,
    nativeGasLimit,
    gasPrice,
    maxPriorityFeePerGas,
    hasL1DataFee: OP_STACK_CHAINS.has(Number(chain)),
    hasNative: coinUnread ? null : Boolean(coin),
  }
}

/** Refuse a transfer whose network fee is above the limit the member was shown for it. */
function requireShownFee(fee, limit, coin) {
  if (limit == null) {
    throw refusal(NOT_SENT.NO_FEE, 'No network fee was shown for this asset, so nothing has been sent for it. Check balances again.')
  }
  if (fee <= limit) return
  const inCoin = (amount) => `${formatUnits(amount, coin?.decimals ?? 18)} ${coin?.symbol ?? 'coin'}`
  throw refusal(
    NOT_SENT.FEE_ABOVE_LIMIT,
    `The network fee for this asset rose to ${inCoin(fee)}. The limit when you checked was ${inCoin(limit)}, so nothing has been sent for it. Check balances again to see the new fee.`,
  )
}

const UNCONFIRMED =
  'We could not confirm whether this transfer went through. Check it in a block explorer before you try again.'

const EARLIER_HELD =
  'The network still has an earlier transfer of this asset, and that one may still move it. Nothing new was sent for it.'

/** A leg that threw before its transaction was signed, or that the network refused or reverted. */
const failedLeg = (e) => ({ status: 'failed', ...readTransferFailure(e) })

/**
 * Sign one transfer, send it, and say what became of it. Never throws.
 *
 * Once the transaction is handed to the node there are three answers. `sent`: its own receipt says it
 * succeeded. `failed`: its own receipt says it reverted, or the node refused it AND says it does not
 * know the transaction. `uncertain`: anything else, a wait that timed out or a lost answer included. An
 * uncertain transfer may have moved the asset, so it is not "failed".
 *
 * `tx` is set when the node has the transaction, so its nonce and its fee are spent. `mined` is false
 * when that is not known. An uncertain answer carries its hash and nonce, for `checkUnconfirmed`.
 * `nonceHeld` is set when the node refused because it has another transaction at this nonce.
 */
async function deliver({ signer, client, request, onSigned }) {
  const unconfirmed = (txHash) => ({ status: 'uncertain', error: UNCONFIRMED, txHash, nonce: request.nonce, mined: false })
  let tx
  try {
    tx = await signer.sendTransaction(request, { onSigned })
  } catch (e) {
    const { hash, refused } = e?.broadcast ?? {}
    if (!hash) return failedLeg(e)
    // The answer may be lost and the transaction not, so a refusal alone is not believed.
    const { state } = await lookUp(client, hash)
    if (state === 'missing' && refused) return { ...failedLeg(e), nonceHeld: isReplacementRefusal(e) }
    if (state !== 'found') {
      const answer = endpointAnswerOf(e)
      return { ...unconfirmed(hash), ...(answer && { error: `${UNCONFIRMED} ${answer}` }) }
    }
    tx = { hash, gasLimit: request.gasLimit, wait: () => waitForReceipt(client, hash) }
  }
  // A receipt for another hash is a transaction that took this one's place.
  const isOwn = (receipt) => receipt?.hash === tx.hash || receipt?.transactionHash === tx.hash
  try {
    const receipt = await tx.wait()
    return isOwn(receipt) ? { status: 'sent', txHash: tx.hash, tx, receipt, mined: true } : { ...unconfirmed(tx.hash), tx }
  } catch (e) {
    const receipt = isOwn(e?.receipt) ? e.receipt : null
    if (receipt?.reverted) return { ...failedLeg(e), tx, receipt, mined: true }
    // With a receipt of its own it is mined, whatever else is unknown.
    return { ...unconfirmed(tx.hash), error: incompleteOutcomeMessage(e) ?? UNCONFIRMED, tx, receipt, mined: Boolean(receipt) }
  }
}

/** Ask the node for a transaction: `found`, `missing` only when it says it has none, else `unread`. */
async function lookUp(client, hash) {
  try {
    const transaction = await client.getTransaction({ hash })
    return transaction ? { state: 'found', transaction } : { state: 'unread' }
  } catch (e) {
    return { state: e instanceof TransactionNotFoundError ? 'missing' : 'unread' }
  }
}

/** How a mined transfer ended: `sent`, `reverted`, or `mined` when its receipt does not say. */
async function readEnding(client, hash, transaction) {
  try {
    const receipt = await client.getTransactionReceipt({ hash })
    const { kind } = readReceiptOutcome(receipt, transaction)
    return { [OUTCOME_KIND.SUCCESS]: 'sent', [OUTCOME_KIND.REVERTED]: 'reverted' }[kind] ?? 'mined'
  } catch {
    return 'mined'
  }
}

/**
 * What became of the transfers an earlier sweep could not confirm. Each comes back with a `state`.
 *
 * Nothing may be signed while one of them is (`holdsUpTransfers`):
 * - `waiting`: the network has it and it is not mined. Also when the lookup does not find it but the
 *   account's pending count is past its nonce: something holds that nonce, and it may be this transfer. A
 *   new one at the same nonce would race it, and one at the pending count could be mined as well as it.
 * - `unread`: the network did not say.
 * - `behind`: the network has no record of it, and counts fewer transactions from this account than came
 *   before it. Either this node is behind, or one before it was dropped. A transfer signed at its nonce
 *   would wait behind that gap and could go through much later. If one before it was dropped, this never
 *   clears by itself, so the member can set such a transfer aside (`setAside`). Then it holds nothing up
 *   while it is `behind`, and the sweep starts at the network's own count. Any other answer about it counts
 *   as it does for the rest.
 *
 * It can be sent again:
 * - `missing`: the network has no record of it, nothing holds its nonce, and its nonce is the next one. It
 *   could still turn up, so the next transfer is signed at that same nonce, and at most one of the two can
 *   go through. One further on is `missing` too when every nonce from there up to it belongs to one that
 *   is: the sweep starts at the lowest and signs one after another, so there is no gap before it.
 *
 * It is settled: `sent`, `reverted`, `mined` (its receipt does not say which), or `closed` (not found, and
 * its nonce is used, so if it is not mined already it never will be).
 *
 * @param {{ from: string, chainId?: number, client?: object, transfers: Array<{ txHash: string, nonce: number }> }} args
 */
export async function checkUnconfirmed({ from, chainId, client, transfers }) {
  const publicClient = client ?? getPublicClient(chainId)
  const stateOf = async ({ txHash, nonce }) => {
    if (!publicClient) return 'unread'
    const { state, transaction } = await lookUp(publicClient, txHash)
    if (state === 'unread') return state
    if (state === 'found') return transaction.blockNumber == null ? 'waiting' : readEnding(publicClient, txHash, transaction)
    try {
      const [mined, pending] = await Promise.all(
        ['latest', 'pending'].map((blockTag) => publicClient.getTransactionCount({ address: from, blockTag })),
      )
      if (mined > nonce) return 'closed'
      if (pending > nonce) return 'waiting'
      return mined < nonce ? 'behind' : 'missing'
    } catch {
      return 'unread'
    }
  }
  const checked = await Promise.all(transfers.map(async (t) => ({ ...t, state: await stateOf(t) })))
  const noGapBefore = new Set(checked.filter((t) => t.state === 'missing').map((t) => t.nonce))
  for (const { nonce } of checked.filter((t) => t.state === 'behind').sort((a, b) => a.nonce - b.nonce)) {
    if (noGapBefore.has(nonce - 1)) noGapBefore.add(nonce)
  }
  return checked.map((t) => (t.state === 'behind' && noGapBefore.has(t.nonce) ? { ...t, state: 'missing' } : t))
}

const HOLDS_UP = new Set(['waiting', 'unread', 'behind'])

/** Whether a transfer `checkUnconfirmed` answered for rules out sending anything now. */
export const holdsUpTransfers = ({ state, setAside }) => HOLDS_UP.has(state) && !(state === 'behind' && setAside)

/** Whether it can still go through, so it has to be remembered. */
export const isUnsettled = ({ state }) => HOLDS_UP.has(state) || state === 'missing'

/**
 * Sweep ALL supported assets held by the legacy key to `to`. Transfers each
 * ERC-20 first, then the native currency last (leaving a gas reserve so the
 * transaction pays for itself). A single asset failing NEVER aborts the rest —
 * every asset gets an honest outcome, so nothing is silently dropped and funds
 * are never stranded.
 *
 * What the member was shown bounds what is signed: `quoted` is the `quoteAllAssets` answer the
 * surface displayed, and a leg whose gas limit times price is above its `feeLimit` there is
 * refused. Required, so that a caller cannot sweep without having shown a fee.
 *
 * Balances are read again here. An asset whose balance cannot be read now is a failed outcome,
 * whatever the quote said: it is never taken for empty.
 *
 * Every asset the quote showed a balance for ends with an outcome, `GONE` when it is empty now. Every
 * `skipped` or `failed` outcome carries a `NOT_SENT` code as `reason`; `EMPTY` is the coin that the
 * other transfers' fees used up.
 *
 * An `uncertain` transfer that is not known to be mined ends the sweep, and the rest are `NOT_TRIED`.
 * Nobody knows whether its nonce is used. A transfer signed at the next nonce could wait behind a gap
 * and go through much later, and one signed at the same nonce could replace it.
 *
 * @param {object} args
 * @param {object} args.quoted - the quote on screen when the member confirmed
 * @param {Array<{ asset: object, txHash: string, nonce: number, setAside?: boolean }>} [args.unconfirmed] -
 *   transfers from this account that an earlier sweep left `uncertain`. Nothing is signed while one of them
 *   holds up the sweep, and the first transfer is signed at the lowest nonce of those that are `missing`
 * @param {(signed: { asset: object, txHash: string, nonce: number }) => void} [args.onSigned] - called when a
 *   transfer is signed, before it is sent, so that it can be written down first. The outcome of that same
 *   asset is the next `onProgress`
 * @param {(outcome: object) => void} [args.onProgress] - called after each asset
 * @returns {Promise<Array<{ asset: object, status: 'sent'|'skipped'|'failed'|'uncertain', reason?: string,
 *   txHash?: string, error?: string, detail?: object }>>}
 */
export async function sweepAllAssets({ kind, secret, to, chainId, client, registry, quoted, unconfirmed = [], onSigned, onProgress }) {
  if (!isAddress(to)) throw new Error('Enter a valid destination address.')
  const publicClient = client ?? getPublicClient(chainId)
  if (!publicClient) throw new Error('No network connection to read balances.')
  const from = addressFromSecret({ kind, secret })
  if (to.toLowerCase() === from.toLowerCase()) {
    throw new Error('Choose a destination other than the legacy account.')
  }
  const chain = chainId ?? publicClient.chain?.id
  if (
    quoted?.from !== from ||
    quoted.to?.toLowerCase() !== to.toLowerCase() ||
    Number(quoted.chainId) !== Number(chain)
  ) {
    throw new Error('The account, destination or network changed since you checked. Nothing has been sent. Check balances again.')
  }
  const earlier = await checkUnconfirmed({ from, client: publicClient, transfers: unconfirmed })
  if (earlier.some(holdsUpTransfers)) {
    throw new Error('An earlier transfer is not confirmed yet. Nothing has been sent. Check balances again.')
  }
  const [holdings, { gas: nativeGasLimit, error: coinGasError }] = await Promise.all([
    readBalances({ client: publicClient, from, chainId, registry }),
    // Kept until the coin's turn: it is the coin that cannot be sent, not the assets ahead of it.
    coinTransferGas(publicClient, { from, to, chainId: chain }).then((gas) => ({ gas }), (error) => ({ gas: null, error })),
  ])
  const coin = supportedAssetsForChain(chainId, registry).find((a) => a.kind === 'native')
  const shown = (asset) => quoted.holdings.find((h) => isSameAsset(h.asset, asset))
  const shownLimit = (asset) => shown(asset)?.feeLimit ?? null
  // Gas alone: the coin's Ethereum data fee, where there is one, is read when its turn comes.
  const gasReserveAt = (p) => (nativeGasLimit == null ? null : nativeGasLimit * p)
  /*
   * ONE client for the whole sweep — the reads, the nonce, the fee schedule and every send.
   *
   * Both of the bookkeeping arguments below (the sweep's own nonce, the sweep's own coin figure)
   * are about a node that has not yet caught up with the leg before it. Resolving a second client
   * for the writes would put the sends on a route the reads never used, which does not make those
   * arguments wrong so much as unanchored: there would be no single node whose view they are
   * about.
   */
  const signer = signerForSecret({ kind, secret }, { chainId, client: publicClient })
  const outcomes = []
  const record = (o) => {
    outcomes.push(o)
    if (onProgress) onProgress(o)
  }

  /*
   * The nonce is tracked HERE rather than left to the provider.
   *
   * Every leg is signed by the same account through one provider, which looks the nonce up per
   * send — and that lookup can be stale. ethers caches it briefly, and a failover RPC pool
   * (spec 069) can answer from a node that has not yet seen the previous transfer. Either way the
   * next transfer reuses the previous nonce, the node rejects it as already used, and assets the
   * member was told would move quietly do not — which is exactly the stranding this function
   * exists to prevent. (Reproduced by the full-tier sweep spec on a fast local chain, where the
   * first transfer confirms inside the cache window.)
   *
   * Read once, then advance ONLY when a transfer was actually broadcast: an asset that fails
   * before broadcast consumes no nonce, and one that reverts after broadcast consumes its own,
   * so the assets behind it never queue up behind a gap that will never be filled.
   *
   * With an earlier transfer `missing`, the sweep starts at ITS nonce, whatever the node counts now: that
   * is what makes the new transfer and the earlier one unable to both go through.
   */
  const missing = earlier.filter((t) => t.state === 'missing')
  // These can turn up while we send. One `behind` is here only when the member set it aside.
  const mayTurnUp = earlier.filter(isUnsettled)
  let nonce = missing.length
    ? Math.min(...missing.map((t) => t.nonce))
    : await publicClient.getTransactionCount({ address: from, blockTag: 'pending' })

  /*
   * The coin balance is tracked HERE as well, for the same reason the nonce is — and it is the
   * same failure, one layer along.
   *
   * The coin leg re-reads its balance so the ERC-20 legs' gas is accounted for. But that read can
   * be STALE: a node serves from the state it has, and a failover RPC pool (spec 069) can answer
   * from one that has not yet seen the token transfer — ethers additionally shared an identical
   * `getBalance` for 250ms of its own. On a fast local chain an ERC-20 leg mines well inside that
   * window, so the "fresh" read comes back as the balance BEFORE it paid its gas — the sweep then
   * asks to send coin the account no longer holds, the node refuses it for insufficient funds,
   * and (because Hardhat's wording contains no string the library recognises) the member was
   * shown a placeholder against their coin rather than a reason.
   *
   * So the sweep keeps its own figure: the quoted balance, less what each BROADCAST leg actually
   * took, from its receipt. The coin leg is then sized from the SMALLER of that and the live read
   * — two independent estimates, neither trusted alone, and the conservative one governs.
   * (Issues #1301/#1327; intermittent in `28-legacy-recovery-sweep.cy.js::LKR-S2`.)
   */
  let halted = false
  /** Send one leg and keep the sweep's own figures in step with what became of it. */
  const send = async (asset, request, l1Fee) => {
    const { tx, receipt, mined, nonceHeld, ...outcome } = await deliver({
      signer,
      client: publicClient,
      request: { ...request, nonce },
      onSigned: (txHash) => onSigned?.({ asset, txHash, nonce }),
    })
    if (tx) {
      nonce += 1
      coinSpent += coinSpentBy(tx, receipt, price, l1Fee)
    }
    if (outcome.status === 'uncertain' && !mined) halted = true
    if (nonceHeld && mayTurnUp.length) {
      // An earlier transfer turned up after all. Those below this nonce have been replaced by this sweep.
      halted = true
      const held = mayTurnUp.find((t) => t.nonce >= nonce && isSameAsset(t.asset, asset))
      if (held) return { status: 'uncertain', error: EARLIER_HELD, txHash: held.txHash, nonce: held.nonce }
    }
    return outcome
  }

  const coinHeld = holdings.find((h) => h.asset.kind === 'native')
  const quotedCoin = coinHeld ? coinHeld.balance : 0n
  let coinSpent = 0n
  /** What the sweep believes is left, or null when the coin balance was not read. */
  const trackedCoin = () => {
    if (quotedCoin == null) return null
    return quotedCoin > coinSpent ? quotedCoin - coinSpent : 0n
  }

  /*
   * The fee schedule every leg is PINNED to. Starts at the price the member was shown and only ever
   * rises (`raisedFeeSchedule`), so the reserve the coin leg keeps back is sized from the same
   * schedule the legs ahead of it were priced at. A rise is kept only once a leg has passed the
   * member's limit at that price: one absurd answer fails one leg, not every leg behind it.
   */
  let price = quoted.gasPrice
  let priority = quoted.maxPriorityFeePerGas

  for (const { asset, balance } of holdings) {
    if (balance === 0n) {
      if (shown(asset)?.balance) {
        record({ asset, status: 'skipped', reason: NOT_SENT.GONE, error: 'The balance was gone when we came to move it.' })
      }
      continue
    }
    if (balance == null) {
      record({
        asset,
        status: 'failed',
        reason: NOT_SENT.UNREAD,
        error: 'The balance could not be read, so nothing has been sent for this asset. Check balances again.',
      })
      continue
    }
    if (halted) {
      record({ asset, status: 'skipped', reason: NOT_SENT.NOT_TRIED, error: 'Not tried, because an earlier transfer is not confirmed.' })
      continue
    }
    if (asset.kind === 'native') {
      /*
       * Re-read the coin balance instead of trusting the quote's.
       *
       * Every ERC-20 leg above paid its gas out of THIS balance, so by the time the native leg
       * runs the quote's figure is stale by exactly that much — and the reserve only ever covered
       * the native transfer's own gas. Sending `quotedBalance - reserve` therefore asks to spend
       * more than the account still holds, and the node rejects it for insufficient funds: with
       * any ERC-20 to move first, the coin was left behind every time, reported as a failure the
       * member could do nothing about. (Found by the full-tier sweep spec; the unit suite could
       * not see it, because a stubbed provider's balance never moves.)
       */
      let read = null
      try {
        read = await publicClient.getBalance({ address: from })
      } catch {
        /* the live read is one of two estimates, not the only one — fall back to the tracked figure */
      }
      const tracked = trackedCoin()
      const current = read == null ? tracked : (read < tracked ? read : tracked)
      // Both figures have to say so. One alone can be a stale node, or an upper bound on what was spent.
      if (read === 0n && tracked === 0n) {
        record({ asset, status: 'skipped', reason: NOT_SENT.EMPTY, error: 'The network fees of the other transfers used all of it.' })
        continue
      }

      /*
       * Re-read the FEE for the same reason the balance is re-read, and it is a separate failure.
       *
       * The quoted reserve was derived from a fee read BEFORE any ERC-20 leg mined. On a
       * chain whose base fee is rising the transaction's own max fee is larger than the reserve set
       * aside for it, so `value + gas > balance` and the node refuses it for insufficient funds —
       * the coin is left behind, reported as a failure the member could do nothing about. A
       * REVERTING ERC-20 leg is the sharpest case, because a reverted transfer consumes its whole
       * gas limit, which is exactly what fills a block and lifts the base fee.
       *
       * Never reserve LESS than the quote did: a falling fee is not a reason to cut the margin the
       * member was quoted, and `raisedFeeSchedule` keeps this strictly safer than what it replaces.
       */
      const coinFee = await raisedFeeSchedule(publicClient, price, priority)
      let fees
      let l1Fee
      let reserve = gasReserveAt(coinFee.price)
      const detail = () => outcomeDetail({
        gasPrice: coinFee.price,
        gasLimit: nativeGasLimit,
        reserve,
        balance: current,
        coinBalance: current,
      })
      try {
        fees = pinnedFeeFields(coinFee.price, coinFee.priority)
        if (coinGasError) throw coinGasError
        l1Fee = await l1DataFee(publicClient, { from, to, value: current, chainId: chain })
        reserve += l1Fee
        // Before the "not enough" answer below: a fee above the limit is a refusal, not an empty account.
        requireShownFee(reserve, shownLimit(asset), coin)
      } catch (e) {
        record({ asset, ...failedLeg(e), detail: detail() })
        continue
      }
      price = coinFee.price
      const sendable = current > reserve ? current - reserve : 0n
      if (sendable <= 0n) {
        record({ asset, status: 'skipped', reason: NOT_SENT.BELOW_FEE, error: 'Not enough to cover the network fee.', detail: detail() })
        continue
      }
      /*
       * PIN the fee to the price the reserve was just sized from.
       *
       * `value` is `balance - gasLimit * price`, less the Ethereum data fee where there is one, so
       * the node's funding check (`value + gasLimit * maxFeePerGas <= balance`) holds only while the price the transaction
       * carries is no higher than `price`. Left to ethers, that price is read AGAIN during
       * populate — a second read, at a later moment, with no margin between it and the reserve.
       * Whenever it comes back higher the coin is refused for insufficient funds and reported as
       * a failure the member could do nothing about, which is the whole failure this reserve
       * exists to prevent. Sending the price explicitly turns that inequality into an identity.
       *
       * Pinning is safe as well as exact: `price` is a max fee (base * 2 + tip on an EIP-1559
       * chain), so it still covers a base fee that climbs after the transaction is signed.
       */
      const outcome = await send(asset, { to, value: sendable, gasLimit: nativeGasLimit, ...fees }, l1Fee)
      record({ asset, ...outcome, ...(outcome.status !== 'sent' && { detail: detail() }) })
      continue
    }
    /*
     * The ERC-20 legs are priced on the SAME pinned schedule as the coin leg (issue #1301).
     *
     * Left to the library, each token transfer reads the fee again at populate time — so the coin
     * these legs burn is decided by a price the sweep never saw, taken out of the very balance the
     * coin leg's reserve is computed from. Pinning makes what a leg can cost knowable before it is
     * sent, which is what lets the reserve behind it be sized honestly; the schedule only ever
     * rises, so a token transfer is never pinned below a base fee that would leave it unmineable.
     */
    const tokenFee = await raisedFeeSchedule(publicClient, price, priority)
    let tokenGas = null
    let outcome
    try {
      const fees = pinnedFeeFields(tokenFee.price, tokenFee.priority)
      const data = transferData(to, balance)
      tokenGas = await tokenTransferGas(publicClient, {
        from,
        token: asset.address,
        data,
        chainId: chain,
      })
      const l1Fee = await l1DataFee(publicClient, { from, to: asset.address, data, chainId: chain })
      requireShownFee(tokenGas * tokenFee.price + l1Fee, shownLimit(asset), coin)
      price = tokenFee.price
      priority = tokenFee.priority
      // Every field is stated, so the node is never asked to fill one in.
      outcome = await send(asset, { to: asset.address, data, gasLimit: tokenGas, ...fees }, l1Fee)
    } catch (e) {
      outcome = failedLeg(e)
    }
    record({
      asset,
      ...outcome,
      ...(outcome.status !== 'sent' && {
        detail: outcomeDetail({
          gasPrice: tokenFee.price,
          gasLimit: tokenGas,
          reserve: gasReserveAt(tokenFee.price),
          balance,
          coinBalance: trackedCoin(),
        }),
      }),
    })
  }

  return outcomes
}
