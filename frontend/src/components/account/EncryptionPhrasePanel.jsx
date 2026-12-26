import { useState } from 'react'
import { useWallet } from '../../hooks/useWalletManagement'
import { checkSeedPhrase, readSeedPhrase, restoreSeedPhrase } from '../../lib/passkey/encryption'
import { sessionCredential } from '../../lib/passkey/sessionCredential'
import AccordionSection from './AccordionSection'
import ActionSheet from './ActionSheet'
import './EncryptionPhrasePanel.css'

/**
 * Recovery ▸ Encryption key phrase (B-041): write the account's encryption key down as 28 words,
 * and bring it back on another device.
 *
 * The words exist in this component's state while a sheet is open and nowhere else. There is no
 * copy button (a clipboard is read by other apps and synced between devices), and errors shown
 * here name word positions, never words.
 *
 * A restore is two steps. First the key is compared with what the account has published, with
 * nothing saved; then the member decides. What is said afterwards is what was checked, no more.
 */
const OUTCOME = {
  active: 'This browser now uses this key for this account.',
  'already-active': 'This browser already uses this key. Nothing was changed.',
  held:
    'This browser already uses a different encryption key for this account, and it stays in use. The key you ' +
    'entered was saved beside it, but the app cannot switch to it yet. Keep this phrase, and keep the device you wrote it down from.',
}
OUTCOME['already-held'] = OUTCOME.held

function checkLine({ kind, network, state }) {
  if (kind === 'backup') {
    return {
      match: 'It opens your current backup.',
      differs: 'It does not open your current backup.',
      none: 'You have no backup to compare it with.',
      unreadable: 'We could not check it against your backup.',
    }[state]
  }
  return {
    match: `It is the encryption key registered on ${network}.`,
    differs: `It is not the encryption key registered on ${network}.`,
    none: `No encryption key is registered on ${network}.`,
    unreadable: `We could not check the encryption key registered on ${network}.`,
  }[state]
}

/** Only our own sentences reach the screen. Anything else could carry text we did not write. */
function messageFor(err) {
  if (err?.name === 'CeremonyCancelled') return 'The passkey prompt was closed. Nothing was changed.'
  if (err?.name === 'EncryptionUnavailable' || err?.name === 'RecoveryPhraseError') return err.message
  return 'That did not work. Nothing was changed. Try again.'
}

/**
 * Each step replaces the button that was pressed, which would drop focus out of the dialog. The new
 * step's first element takes it instead, and a screen reader reads that element out.
 */
const takeFocus = (el) => el?.focus()

function Checks({ checks }) {
  return (
    <ul className="action-sheet__list">
      {checks.map((c) => (
        <li key={`${c.kind}:${c.network ?? ''}`}>{checkLine(c)}</li>
      ))}
      <li>We cannot check your Bitcoin wallet. Compare its addresses with ones you know.</li>
    </ul>
  )
}

export default function EncryptionPhrasePanel() {
  const { address, loginMethod } = useWallet() || {}
  const [sheet, setSheet] = useState(null) // null | 'show' | 'restore'
  const [words, setWords] = useState(null)
  const [typed, setTyped] = useState('')
  const [checks, setChecks] = useState(null)
  const [result, setResult] = useState(null) // { outcome, otherKey }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  if (loginMethod !== 'passkey' || !address) return null

  const { credentialId, prfCapable } = sessionCredential(address)
  const differs = checks?.some((c) => c.state === 'differs')

  const close = () => {
    setSheet(null)
    setWords(null)
    setTyped('')
    setChecks(null)
    setResult(null)
    setError(null)
  }

  const run = async (work, done) => {
    setBusy(true)
    setError(null)
    try {
      done(await work())
    } catch (err) {
      setError(messageFor(err))
    } finally {
      setBusy(false)
    }
  }
  const show = () => run(() => readSeedPhrase({ account: address, credentialId }), setWords)
  const check = () => run(() => checkSeedPhrase({ account: address, phrase: typed }), setChecks)
  const restore = () => run(() => restoreSeedPhrase({ account: address, credentialId, phrase: typed }), setResult)

  const problem = error && (
    <p className="action-sheet__notice action-sheet__notice--error" role="alert">
      {error}
    </p>
  )

  return (
    <>
      <AccordionSection id="encryption-phrase" title="Encryption key phrase" summary="Move your encryption key to another device">
        <p className="section-description">
          Your encryption key opens your Bitcoin wallet, your encrypted backup and your private wager terms. It is
          saved only in the browser or app where it was set up, and it does not follow your passkey. Write it down as
          28 words to restore it somewhere else.
        </p>
        {prfCapable === false ? (
          <p className="encryption-phrase__note" role="note">
            This passkey cannot hold an encryption key. Sign in with a passkey that can, on a device that supports it.
          </p>
        ) : (
          <div className="key-actions">
            <button type="button" className="key-action-btn secondary" aria-haspopup="dialog" onClick={() => setSheet('show')}>
              Show my phrase
            </button>
            <button type="button" className="key-action-btn secondary" aria-haspopup="dialog" onClick={() => setSheet('restore')}>
              Restore from a phrase
            </button>
          </div>
        )}
      </AccordionSection>

      <ActionSheet open={sheet === 'show'} onClose={close} title="Your encryption key phrase" closeDisabled={busy}>
        {/* Says THAT the words are here. Reading them aloud is left to the member, who has focus on the list. */}
        <p className="sr-only" role="status">
          {words ? 'Your 28 words are shown.' : ''}
        </p>
        {words ? (
          <>
            <p className="action-sheet__text">
              Write these 28 words on paper, in order. They work only in this app, only for this account. Other wallets
              cannot open them.
            </p>
            {/* role="list": Safari drops the list semantics of a list styled without markers. */}
            <ol
              className="encryption-phrase__words"
              role="list"
              aria-label="Encryption key phrase, 28 words in order"
              translate="no"
              tabIndex={-1}
              ref={takeFocus}
            >
              {words.map((word, i) => (
                <li key={i}>{word}</li>
              ))}
            </ol>
            <div className="action-sheet__actions">
              <button type="button" className="btn btn-primary" onClick={close}>
                I wrote it down
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="action-sheet__warn">
              Anyone with these words can take your Bitcoin and, with a copy of your encrypted data, read it. Make sure
              nobody can see your screen. We never ask you for them.
            </p>
            <p className="action-sheet__text">
              They do not restore your passkey or the account itself. For that, add a second passkey or link a wallet.
            </p>
            {problem}
            <div className="action-sheet__actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={show} disabled={busy}>
                {busy ? 'Waiting for your passkey…' : 'Show with my passkey'}
              </button>
            </div>
          </>
        )}
      </ActionSheet>

      <ActionSheet open={sheet === 'restore'} onClose={close} title="Restore your encryption key" closeDisabled={busy}>
        {result && (
          <>
            <p key="outcome" className="action-sheet__text" role="status" tabIndex={-1} ref={takeFocus}>
              {OUTCOME[result.outcome]}
            </p>
            <Checks checks={checks} />
            {result.otherKey && (
              <p className="action-sheet__warn">
                Another passkey in this browser holds a different encryption key, or one we could not identify. Before
                you remove that passkey, sign in with it and write its phrase down too.
              </p>
            )}
            <div className="action-sheet__actions">
              <button type="button" className="btn btn-primary" onClick={close}>
                Done
              </button>
            </div>
          </>
        )}
        {!result && checks && (
          <>
            <p key="review" className="action-sheet__text" role="status" tabIndex={-1} ref={takeFocus}>
              The words are right for this account. Nothing has been saved yet. This is what we found about this key:
            </p>
            <Checks checks={checks} />
            {differs && (
              <p className="action-sheet__warn">
                This account has also used another encryption key. If you restore this one here, this browser uses it for
                Bitcoin, backup and private terms, unless it already uses another. What the other key locked stays
                locked.
              </p>
            )}
            {problem}
            <div className="action-sheet__actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={restore} disabled={busy}>
                {busy ? 'Waiting for your passkey…' : differs ? 'Restore it anyway' : 'Restore with my passkey'}
              </button>
            </div>
          </>
        )}
        {!result && !checks && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              check()
            }}
          >
            <label className="encryption-phrase__label" htmlFor="encryption-phrase-input">
              Your 28 words, in order
            </label>
            <p className="action-sheet__text" id="encryption-phrase-help">
              Use the phrase this app showed you for this account. A word list from another wallet does not work here.
            </p>
            {/* Spell checkers, autocomplete and writing assistants can send what is typed to a third party. */}
            <textarea
              id="encryption-phrase-input"
              className="encryption-phrase__input"
              aria-describedby="encryption-phrase-help"
              rows={5}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={busy}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              data-gramm="false"
            />
            {problem}
            <div className="action-sheet__actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || !typed.trim()}>
                {busy ? 'Checking…' : 'Check these words'}
              </button>
            </div>
          </form>
        )}
      </ActionSheet>
    </>
  )
}
