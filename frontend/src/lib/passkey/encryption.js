/**
 * Passkey encryption keys (spec 041) — the PRF → master-seed → X25519/X-Wing
 * bridge that lets a passkey account participate in FairWins envelope encryption
 * exactly like an EOA, WITHOUT an EOA signature.
 *
 * Flow:
 *   1. Recover the per-account master seed with the WebAuthn PRF extension — ONE
 *      assertion ceremony (prfKeys.js). A new seed is made only for an account created
 *      in this tab, or when the member says this is their first use (createMasterSeed).
 *      For an account made since B-040 the seed is made BY its first passkey (passkeyKey.js).
 *   2. Deterministically derive the X25519 + X-Wing keypairs from that seed
 *      (crypto/envelopeEncryption.js seed helpers). Same seed ⇒ same keys for
 *      every controller that holds it.
 *
 * The returned `publicKey` (X25519, 32 bytes) is exactly what gets published to
 * the on-chain KeyRegistry (keyRegistryService.buildRegisterKeyCalls) so senders
 * can look it up and encrypt to this account — identical interop to the EOA path.
 *
 * Honest degradation (clarification Q1 / FR-012): a non-PRF authenticator, or a
 * credential with no key material on an already-initialized account, surfaces
 * `EncryptionUnavailable` (thrown by prfKeys) — the caller keeps the membership
 * fully valid and only gates encrypted features off.
 */

import { blobStore, initMasterSeed, restoreMasterSeed, unwrapMasterSeed, unwrapSavedSeeds, EncryptionUnavailable, requirePrfHere } from './prfKeys'
import { phraseToSeed, seedToPhrase } from './recoveryPhrase'
import { announceSavedKeysChange, announceSeedChange } from './seedChange'
import { checkSeed } from './seedChecks'
import { findSeedEvidence, SEED_STATES } from './seedEvidence'
import { clearNewAccount, isNewAccount } from './newAccount'
import { passkeyKind } from './credentials'
import { noteKeyOpened } from './keyRegistration'
import { listOf, offeredKeyUses } from './keyUses'
import { doubtAbout, openPasskeyKey, refuseByKind } from './passkeyKey'
import { PASSKEY_KINDS } from './userHandle'
import { deriveKeyPairFromSeed, deriveXWingKeyPairFromSeed } from '../../utils/crypto/envelopeEncryption'

const NO_SEED = {
  [SEED_STATES.EXISTS_ELSEWHERE]:
    'this account already has an encryption key, and this browser does not hold it. If you wrote down its ' +
    'phrase, restore it under Recovery ▸ Encryption key phrase. Otherwise use FairWins on the device or browser where ' +
    'you set it up, and do not clear its data. No new key was created',
  [SEED_STATES.UNVERIFIED]:
    'we could not check whether this account already has an encryption key, so no new one was created. Try again in a moment',
  [SEED_STATES.RECORDS_UNREADABLE]:
    'a record saved in this browser could not be read, so we cannot tell whether this account already has an ' +
    'encryption key. No new one was created, and trying again will not help. Restore your key from its phrase under ' +
    'Recovery ▸ Encryption key phrase. If that is refused too, use another browser',
  get [SEED_STATES.NOT_FOUND]() {
    const { bitcoin, backup, wagers } = offeredKeyUses()
    const used = listOf([bitcoin && 'Bitcoin', backup && 'backup', wagers && 'private wagers'], 'or') || 'an encryption key'
    return (
      'this browser holds no encryption key for this account. If this is your first time, create one under ' +
      `Recovery ▸ Encryption key. If you have used ${used} before, restore your ` +
      'key under Recovery ▸ Encryption key phrase, or use the device or browser that has it'
    )
  },
  'later-passkey':
    'this browser holds no encryption key for this account, and this passkey is not the one the account was made ' +
    'with. The first passkey may hold the key, or make it by itself. Sign in with that one, or restore the key under ' +
    'Recovery ▸ Encryption key phrase. If this account never had an encryption key, create one under Recovery ▸ Encryption key',
  'no-mark':
    'this browser holds no encryption key for this account, and your passkey provider did not tell us whether this ' +
    'passkey makes one by itself. If the app said so when you created the account, do not create another. Restore the ' +
    'key under Recovery ▸ Encryption key phrase, or use the device or browser that has it. If this is your first time, ' +
    'create one under Recovery ▸ Encryption key',
  'other-passkey':
    'the encryption key saved in this browser belongs to a different passkey on this account. Sign in with that passkey to use it, ' +
    'or restore the key for this one under Recovery ▸ Encryption key phrase',
}

/** Why this session has no seed, as the error to throw. Reads chains; starts no ceremony. */
async function missingSeed({ account, credentialId, store, deps }) {
  const evidence = await (deps.findSeedEvidence ?? findSeedEvidence)(account, deps.evidence)
  // Another passkey's copy sits in this browser: name that first, it is the nearest way back.
  // It also proves a seed exists, so nothing the chains say can make a new one an option.
  const code = store.listCredentials(account).length > 0 ? 'other-passkey' : evidence
  if (code !== SEED_STATES.NOT_FOUND) return new EncryptionUnavailable(NO_SEED[code], code)
  const doubt = doubtAbout(account, credentialId, deps.storage)
  return new EncryptionUnavailable(NO_SEED[doubt ?? code], code, { canCreate: true, doubt })
}

/** Make the first seed, and end the "just created" claim: from here on a seed exists. */
async function firstSeed({ account, credentialId, deps }) {
  const seed = await initMasterSeed({ account, credentialId, deps })
  ;(deps.clearNewAccount ?? clearNewAccount)()
  return seed
}

function requireCredential(account, credentialId) {
  if (!account) throw new Error('resolveMasterSeed: account is required')
  requirePrfHere()
  if (!credentialId) {
    throw new EncryptionUnavailable('no passkey credential is bound to this session — sign in again')
  }
}

/**
 * The account's master seed (one PRF ceremony), or an `EncryptionUnavailable` saying why not.
 *
 * It NEVER quietly makes a new seed for an account that may already have one (B-038). A wrapped
 * copy for this credential is unwrapped; an account created in this very tab gets its first seed;
 * everything else throws, with `code` naming the state:
 *   store-unreadable | unlock-failed | other-passkey | exists-elsewhere | unverified | records-unreadable | not-found
 * and the `passkey-key-…` ones of passkeyKey.js.
 *
 * @param {object} opts
 * @param {string} opts.account - passkey smart-account address
 * @param {string} opts.credentialId - the session credential (pins the ceremony)
 * @param {object} [opts.deps] - injectable getAssertion / store / subtle / findSeedEvidence for tests
 * @returns {Promise<Uint8Array>} 32-byte master seed (memory-only)
 */
export async function resolveMasterSeed({ account, credentialId, deps = {} }) {
  return (await seedsFor({ account, credentialId, deps, open: openOnly })).seed
}

const openOnly = async (args) => ({ seed: await unwrapMasterSeed(args), others: [] })

/**
 * Make the account's first seed because the MEMBER said this is their first use. The evidence is
 * read again here, so their answer cannot override a seed we know about or could not rule out.
 * Must be reached only from a control that asked the question.
 */
export async function createMasterSeed({ account, credentialId, deps = {} }) {
  return (await seedsFor({ account, credentialId, create: true, deps, open: openOnly })).seed
}

/**
 * `resolveMasterSeed`, plus the other seeds this passkey has saved here, with the same ONE prompt.
 * `others` are for reading what they locked. Lock anything new with `seed`.
 * @returns {Promise<{seed: Uint8Array, others: Uint8Array[]}>}
 */
export async function resolveSavedSeeds({ account, credentialId, deps = {} }) {
  return seedsFor({ account, credentialId, deps, open: unwrapSavedSeeds })
}

/** Another device may have switched since, and the registered key shows that (B-040). */
async function seedsFor(args) {
  const seeds = await findSeeds(args)
  note(args, seeds)
  return seeds
}

/** Reads the seeds at once, before the caller can wipe them. The network read is not waited for. */
function note({ account, deps }, seeds) {
  void (deps.noteKeyOpened ?? noteKeyOpened)({ account, ...seeds, deps: { storage: deps.storage } })
}

async function findSeeds({ account, credentialId, create = false, deps, open }) {
  requireCredential(account, credentialId)
  const store = deps.store ?? blobStore()
  if (store.get(account, credentialId)) return open({ account, credentialId, deps })
  const kind = passkeyKind(credentialId, deps.storage)
  if (kind === PASSKEY_KINDS.FIRST) {
    const seed = await openPasskeyKey({ account, credentialId, create, deps })
    if (!seed) throw new EncryptionUnavailable(NO_SEED[SEED_STATES.RECORDS_UNREADABLE], SEED_STATES.RECORDS_UNREADABLE)
    ;(deps.clearNewAccount ?? clearNewAccount)()
    return { seed, others: [] }
  }
  const missing = await missingSeed({ account, credentialId, store, deps })
  // That took a network read. Another call may have written this passkey's copy meanwhile.
  if (store.get(account, credentialId)) return open({ account, credentialId, deps })
  // For an account made here moments ago an unanswered read is no reason to stop, but a seed we
  // can SEE is: the passkey may already have been used on another device.
  const unproven = missing.code !== 'other-passkey' && missing.code !== SEED_STATES.EXISTS_ELSEWHERE
  const mayCreate = create ? missing.canCreate : unproven && (deps.isNewAccount ?? isNewAccount)(account, credentialId)
  // A marked passkey that does not make the key must not get a random one, whoever asks (B-040).
  if (mayCreate || missing.canCreate) {
    const refused = refuseByKind({ kind, account, storage: deps.storage })
    if (refused) throw refused
  }
  if (!mayCreate) throw missing
  return { seed: await firstSeed({ account, credentialId, deps }), others: [] }
}

/**
 * The 28 words for the seed in use here. Always a fresh passkey prompt, and never makes a RANDOM seed:
 * with no copy in this browser it throws the same reason `resolveMasterSeed` would. A passkey that makes
 * its account's key opens it here under the same rules as anywhere else.
 */
export async function readSeedPhrase({ account, credentialId, deps = {} }) {
  requireCredential(account, credentialId)
  const store = deps.store ?? blobStore()
  const makesKey = passkeyKind(credentialId, deps.storage) === PASSKEY_KINDS.FIRST
  if (!store.get(account, credentialId) && !makesKey) throw await missingSeed({ account, credentialId, store, deps })
  const seed = await resolveMasterSeed({ account, credentialId, deps })
  try {
    return seedToPhrase({ account, seed })
  } finally {
    seed.fill(0)
  }
}

/**
 * Read the words offline, then compare the seed with what this account has published. Writes
 * nothing and asks for no passkey: the member sees the answer before anything is saved.
 */
export async function checkSeedPhrase({ account, phrase, deps = {} }) {
  const seed = phraseToSeed({ account, phrase })
  try {
    return await (deps.checkSeed ?? checkSeed)({ account, seed })
  } finally {
    seed.fill(0)
  }
}

/** Save the seed a phrase holds. See `restoreMasterSeed` for the outcomes. */
export async function restoreSeedPhrase({ account, credentialId, phrase, deps = {} }) {
  requireCredential(account, credentialId)
  const seed = phraseToSeed({ account, phrase })
  try {
    const result = await restoreMasterSeed({ account, credentialId, seed, deps })
    if (result.outcome === 'active' || result.outcome === 'already-active') note({ account, deps }, { seed })
    if (result.outcome === 'active') announceSeedChange()
    else if (result.outcome === 'held') announceSavedKeysChange()
    // The account has a seed now, so "just created here" must not make another.
    ;(deps.clearNewAccount ?? clearNewAccount)()
    return result
  } finally {
    seed.fill(0)
  }
}

/**
 * Ensure the passkey account's encryption keypairs, deriving them from the PRF
 * master seed. Shape matches the EOA `ensureInitialized` contract so it can drop
 * into usePurchaseFlow's `sign` step (`{ publicKey }` is required; the rest lets
 * callers encrypt/decrypt locally).
 *
 * @param {object} opts - { account, credentialId, deps, create }; `create: true` only after the
 *   member confirmed this is their first use (see createMasterSeed)
 * @returns {Promise<{publicKey: Uint8Array, privateKey: Uint8Array,
 *   xwingPublicKey: Uint8Array, xwingSecretKey: Uint8Array, others: object[]}>} `others`: the same
 *   four keys for each other saved seed. Read with them, never encrypt to them.
 * @throws {EncryptionUnavailable} on a non-PRF authenticator or missing key material
 */
export async function ensurePasskeyEncryptionKeys({ account, credentialId, create = false, deps = {} }) {
  const { seed, others } = create
    ? { seed: await createMasterSeed({ account, credentialId, deps }), others: [] }
    : await resolveSavedSeeds({ account, credentialId, deps })
  return { ...keysFromSeed(seed), others: others.map(keysFromSeed) }
}

function keysFromSeed(seed) {
  const x25519 = deriveKeyPairFromSeed(seed)
  const xwing = deriveXWingKeyPairFromSeed(seed)
  return {
    publicKey: x25519.publicKey,
    privateKey: x25519.privateKey,
    xwingPublicKey: xwing.publicKey,
    xwingSecretKey: xwing.secretKey,
  }
}
