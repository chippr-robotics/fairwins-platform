import { useEffect, useRef, useState } from 'react'
import { useWallet } from '../../hooks/useWalletManagement'
import { readSeedPhrase, restoreSeedPhrase } from '../../lib/passkey/encryption'
import { sessionCredential } from '../../lib/passkey/sessionCredential'
import AccordionSection from './AccordionSection'
import ActionSheet from './ActionSheet'
import './EncryptionPhrasePanel.css'

/**
 * Recovery ▸ Encryption key phrase (B-041): write the account's encryption key down as 28 words,
 * and bring it back on another device.
 *
 * The words exist in this component's state while the sheet is open and nowhere else. There is no
 * copy button (a clipboard is read by other apps and synced between devices), and errors shown
 * here name word positions, never words.
 */
const RESULT = {
  active: 'Your encryption key is restored in this browser. Your Bitcoin wallet, backup and private terms open with this passkey.',
  'already-active': 'This browser already uses this key. Nothing was changed.',
  held:
    'This browser already uses a different encryption key for this account, and it stays in use. The key you ' +
    'entered was saved beside it, but the app cannot switch to it yet. Keep this phrase, and keep the device you wrote it down from.',
}
RESULT['already-held'] = RESULT.held

/** Only our own sentences reach the screen. Anything else could carry text we did not write. */
function messageFor(err) {
  if (err?.name === 'CeremonyCancelled') return 'The passkey prompt was closed. Nothing was changed.'
  if (err?.name === 'EncryptionUnavailable' || err?.name === 'RecoveryPhraseError') return err.message
  return 'That did not work. Nothing was changed. Try again.'
}

export default function EncryptionPhrasePanel() {
  const { address, loginMethod } = useWallet() || {}
  const [sheet, setSheet] = useState(null) // null | 'show' | 'restore'
  const [words, setWords] = useState(null)
  const [typed, setTyped] = useState('')
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  // A passkey prompt can outlive the page, or the account. Its answer must not be shown then.
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  if (loginMethod !== 'passkey' || !address) return null

  const { credentialId, prfCapable } = sessionCredential(address)
  const unsupported = prfCapable === false

  const close = () => {
    setSheet(null)
    setWords(null)
    setTyped('')
    setError(null)
    // Keys already derived in this page may come from before the restore. Reloading drops them all.
    if (result === 'active') window.location.reload()
    setResult(null)
  }

  const run = async (work, done) => {
    setBusy(true)
    setError(null)
    try {
      const value = await work()
      if (live.current) done(value)
    } catch (err) {
      if (live.current) setError(messageFor(err))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  const show = () => run(() => readSeedPhrase({ account: address, credentialId }), setWords)
  const restore = () =>
    run(
      () => restoreSeedPhrase({ account: address, credentialId, phrase: typed }),
      (outcome) => {
        setTyped('')
        setResult(outcome)
      }
    )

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
        {unsupported ? (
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
        {words ? (
          <>
            <p className="action-sheet__text">
              Write these 28 words on paper, in order. They work only in this app, only for this account. Other wallets
              cannot open them.
            </p>
            <ol className="encryption-phrase__words" aria-label="Encryption key phrase" translate="no">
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
        {result ? (
          <>
            <p className="action-sheet__text" role="status">
              {RESULT[result]}
            </p>
            <div className="action-sheet__actions">
              <button type="button" className="btn btn-primary" onClick={close}>
                {result === 'active' ? 'Finish and reload' : 'Done'}
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              restore()
            }}
          >
            <label className="encryption-phrase__label" htmlFor="encryption-phrase-input">
              Your 28 words, in order
            </label>
            <p className="action-sheet__text" id="encryption-phrase-help">
              Use the phrase this app showed you for this account. A word list from another wallet does not work here.
            </p>
            {/* Spell checking and autocomplete can send what is typed to a third party. */}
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
            />
            {problem}
            <div className="action-sheet__actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy || !typed.trim()}>
                {busy ? 'Waiting for your passkey…' : 'Restore with my passkey'}
              </button>
            </div>
          </form>
        )}
      </ActionSheet>
    </>
  )
}
