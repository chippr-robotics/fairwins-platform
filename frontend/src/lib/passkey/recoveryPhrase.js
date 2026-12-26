/**
 * The encryption key phrase (B-041): an account's master seed as 28 words a member can write down.
 *
 * NOT a BIP-39 mnemonic. It borrows the BIP-39 English list because those words are easy to tell
 * apart, but it derives nothing by BIP-39 rules and no other wallet can open it. 28 is not a
 * BIP-39 length, so a wallet (and our own `classifySecret`) refuses it instead of opening some
 * other, empty wallet.
 *
 *   bits     field
 *   4        version (1)
 *   16       account tag: SHA-256(TAG_DOMAIN ‖ address)[0..2]
 *   256      seed
 *   32       checksum: SHA-256(SUM_DOMAIN ‖ version ‖ address ‖ seed)[0..4]
 *   = 308 bits, most significant first, as 28 × 11-bit word indexes
 *
 * The header comes first, so no run of 24 words is the bare seed. The phrase is bound to ONE
 * account: a seed restored onto the wrong account would open the wrong Bitcoin wallet in silence.
 *
 * The layout and both domains are PERMANENT for version 1. Phrases are on paper.
 *
 * Errors name a word's POSITION, never the word: they reach the screen and could reach a log.
 */
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { sha256 } from '@noble/hashes/sha2.js'

export const PHRASE_WORDS = 28
const VERSION = 1n
const TAG_DOMAIN = 'fairwins-seed-phrase-account-v1'
const SUM_DOMAIN = 'fairwins-seed-phrase-checksum-v1'
const TOTAL_BITS = 308n

/** `code`: word-count | unknown-word | version | wrong-account | checksum */
export class RecoveryPhraseError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'RecoveryPhraseError'
    this.code = code
  }
}

const toBig = (bytes) => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n)
const fromBig = (n, length) =>
  Uint8Array.from({ length }, (_, i) => Number((n >> BigInt(8 * (length - 1 - i))) & 0xffn))

function addressBytes(account) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(account ?? '')) throw new Error('recovery phrase: an account address is required')
  return fromBig(BigInt(account), 20)
}

function digest(domain, ...parts) {
  const chunks = [new TextEncoder().encode(domain), ...parts]
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.length
  }
  const hash = sha256(all)
  all.fill(0) // it can hold the seed
  return hash
}

const accountTag = (address) => toBig(digest(TAG_DOMAIN, address).slice(0, 2))
const checksum = (address, seed) =>
  toBig(digest(SUM_DOMAIN, Uint8Array.of(Number(VERSION)), address, seed).slice(0, 4))

/**
 * @param {{account: string, seed: Uint8Array}} p
 * @returns {string[]} 28 words. As secret as the seed: show them, never store, log or send them.
 */
export function seedToPhrase({ account, seed }) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('recovery phrase: a 32-byte seed is required')
  const address = addressBytes(account)
  const bits = (((((VERSION << 16n) | accountTag(address)) << 256n) | toBig(seed)) << 32n) | checksum(address, seed)
  return Array.from({ length: PHRASE_WORDS }, (_, i) => wordlist[Number((bits >> (TOTAL_BITS - 11n * BigInt(i + 1))) & 0x7ffn)])
}

/** The words a member typed, whatever numbering, commas or line breaks came with them. */
export function phraseWords(text) {
  return String(text ?? '').normalize('NFKD').toLowerCase().split(/[^a-z]+/).filter(Boolean)
}

/**
 * Read a phrase back, offline, for the account in this session.
 * @returns {Uint8Array} the 32-byte seed
 * @throws {RecoveryPhraseError}
 */
export function phraseToSeed({ account, phrase }) {
  const address = addressBytes(account)
  const words = phraseWords(phrase)
  if (words.length !== PHRASE_WORDS) {
    throw new RecoveryPhraseError(`This phrase has ${PHRASE_WORDS} words, and ${words.length} were entered.`, 'word-count')
  }
  const indexes = words.map((w) => wordlist.indexOf(w))
  const unknown = indexes.flatMap((n, i) => (n < 0 ? [i + 1] : []))
  if (unknown.length > 0) {
    throw new RecoveryPhraseError(
      `Check ${unknown.length === 1 ? 'word' : 'words'} ${unknown.join(', ')}: not in the list these phrases use.`,
      'unknown-word'
    )
  }
  const bits = indexes.reduce((n, i) => (n << 11n) | BigInt(i), 0n)
  if (bits >> 304n !== VERSION) {
    throw new RecoveryPhraseError(
      'This is not a FairWins encryption key phrase, or its first word is wrong. A word list from another wallet does not work here.',
      'version'
    )
  }
  // The tag spans words 1 and 2, so a slip there looks the same as another account's phrase.
  if (((bits >> 288n) & 0xffffn) !== accountTag(address)) {
    throw new RecoveryPhraseError(
      'This phrase belongs to a different account, or one of its first two words is wrong. Check the account you are signed in to.',
      'wrong-account'
    )
  }
  const seed = fromBig((bits >> 32n) & ((1n << 256n) - 1n), 32)
  if ((bits & 0xffffffffn) !== checksum(address, seed)) {
    seed.fill(0) // one wrong word away from the real one
    throw new RecoveryPhraseError('These words do not add up. One is wrong, or two are swapped.', 'checksum')
  }
  return seed
}
