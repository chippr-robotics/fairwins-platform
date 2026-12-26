/**
 * B-041: the 28-word phrase. The vectors were computed by a separate Python implementation of the
 * layout and use made-up seeds. If one changes, phrases already on paper stop working.
 */
import { describe, it, expect } from 'vitest'
import { validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { phraseToSeed, phraseWords, seedToPhrase, PHRASE_WORDS } from '../recoveryPhrase'
import { seedId } from '../seedId'
import { classifySecret } from '../../recovery/legacyKeys'

const VECTORS = [
  {
    account: '0x00000000000000000000000000000000000000aa',
    seed: new Uint8Array(32).fill(7),
    id: 'fd265763d2ae6425',
    phrase:
      'breeze army bright thought alpha deal scrub asthma idea logic bright thought alpha deal scrub asthma idea logic bright thought alpha deal scrub asthma idea seed diary chimney',
  },
  {
    account: '0x1111111111111111111111111111111111111111',
    seed: Uint8Array.from({ length: 32 }, (_, i) => i),
    id: '6002ec16f857bcf2',
    phrase:
      'base equal abandon cake adapt cage dose asthma letter lunar club like asthma joy affair category course appear flame toast boil speak shove demand tiger meat timber market',
  },
]
const [{ account, phrase, seed }] = VECTORS

const refusal = (text, forAccount = account) => {
  try {
    phraseToSeed({ account: forAccount, phrase: text })
  } catch (err) {
    return err
  }
  throw new Error('expected a refusal')
}

describe('encryption key phrase', () => {
  it.each(VECTORS)('matches the pinned vector for $account', (v) => {
    expect(seedToPhrase(v).join(' ')).toBe(v.phrase)
    expect(phraseToSeed({ account: v.account, phrase: v.phrase })).toEqual(v.seed)
    expect(seedId(v.seed)).toBe(v.id)
  })

  it('round-trips random seeds, whatever the case of the address', () => {
    for (let i = 0; i < 50; i += 1) {
      const random = crypto.getRandomValues(new Uint8Array(32))
      const words = seedToPhrase({ account: account.toUpperCase().replace('0X', '0x'), seed: random })
      expect(words).toHaveLength(PHRASE_WORDS)
      expect(phraseToSeed({ account, phrase: words.join(' ') })).toEqual(random)
    }
  })

  it('reads numbered, comma-separated and capitalised words', () => {
    const typed = phraseWords(phrase).map((w, i) => `${i + 1}. ${w.toUpperCase()},`).join('\n')
    expect(phraseToSeed({ account, phrase: typed })).toEqual(seed)
  })

  it('is refused by a BIP-39 wallet and by our own private-key and word-list import', () => {
    expect(validateMnemonic(phrase, wordlist)).toBe(false)
    expect(classifySecret(phrase).kind).toBe('invalid')
  })

  it('refuses a real 24-word BIP-39 list', () => {
    expect(refusal(`${'abandon '.repeat(23)}art`).code).toBe('word-count')
  })

  it('names the position of an unknown word and never the word', () => {
    const err = refusal(phrase.replace('thought', 'zzsecret'))
    expect(err.code).toBe('unknown-word')
    expect(err.message).toMatch(/word 4\b/)
    expect(err.message).not.toMatch(/zzsecret/)
  })

  it('refuses the phrase of another account', () => {
    expect(refusal(phrase, VECTORS[1].account).code).toBe('wrong-account')
  })

  it('refuses another version', () => {
    expect(refusal(phrase.replace('breeze', 'zoo')).code).toBe('version')
  })

  it('every single wrong word is refused, and so are swapped neighbours', () => {
    const words = phraseWords(phrase)
    words.forEach((word, i) => {
      const wrong = [...words]
      wrong[i] = wordlist[(wordlist.indexOf(word) + 1) % 2048]
      expect(() => phraseToSeed({ account, phrase: wrong.join(' ') })).toThrow()
      if (i === 0 || words[i - 1] === word) return
      const swapped = [...words]
      ;[swapped[i - 1], swapped[i]] = [word, words[i - 1]]
      expect(() => phraseToSeed({ account, phrase: swapped.join(' ') })).toThrow()
    })
  })
})
