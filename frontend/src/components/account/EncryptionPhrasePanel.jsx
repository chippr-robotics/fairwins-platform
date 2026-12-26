import { useEffect, useState } from 'react'
import { useWallet } from '../../hooks/useWalletManagement'
import { checkSeedPhrase, readSeedPhrase, restoreSeedPhrase } from '../../lib/passkey/encryption'
import { applyKeySwitch, prepareKeySwitch } from '../../lib/passkey/keySwitch'
import { listSavedKeys } from '../../lib/passkey/prfKeys'
import { onSavedKeysChange } from '../../lib/passkey/seedChange'
import { sessionCredential } from '../../lib/passkey/sessionCredential'
import { nativeCapability, NATIVE_CAPABILITIES } from '../../lib/native/runtime'
import NativeCapabilityNotice from '../native/NativeCapabilityNotice'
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
 *
 * When this passkey has more than one key saved here, the card lists them and can switch (B-042).
 * That works the same way: both keys are checked and shown side by side before anything changes.
 */
const OUTCOME = {
  active: 'This browser now uses this key for this account.',
  'already-active': 'This browser already uses this key. Nothing was changed.',
  held:
    'This browser already uses a different encryption key for this account, and it stays in use. The key you ' +
    'entered was saved beside it. To use it, choose it under Keys saved in this browser.',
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
  if (['EncryptionUnavailable', 'RecoveryPhraseError', 'KeySwitchRefused'].includes(err?.name)) return err.message
  return 'That did not work. Nothing was changed. Try again.'
}

/**
 * Each step replaces the button that was pressed, which would drop focus out of the dialog. The new
 * step's first element takes it instead, and a screen reader reads that element out.
 */
const takeFocus = (el) => el?.focus()

const NO_BITCOIN_CHECK = 'We cannot check your Bitcoin wallet. Compare its addresses with ones you know.'

function CheckLines({ checks }) {
  return checks.map((c) => <li key={`${c.kind}:${c.network ?? ''}`}>{checkLine(c)}</li>)
}

function Checks({ checks }) {
  return (
    <ul className="action-sheet__list">
      <CheckLines checks={checks} />
      <li>{NO_BITCOIN_CHECK}</li>
    </ul>
  )
}

/** A seed's public name, short enough to compare by eye. */
const keyName = (id) => (id ? `Key ${id.slice(0, 4)} ${id.slice(4, 8)}` : 'Key without a name')

/**
 * How the list, its button and the sheet call a saved key. Those without a name are numbered in the
 * order they are listed, so no two buttons say the same.
 */
function labelOf(key, saved) {
  if (key.seedId) return keyName(key.seedId)
  return `Unnamed key ${saved.filter((k) => !k.seedId).findIndex((k) => k.ref === key.ref) + 1}`
}

/** "It is registered" is a claim about the account. Say only what the checks found. */
function registeredKeyLine({ chosen, current }) {
  const checks = [...chosen.checks, ...(current?.checks ?? [])].filter((c) => c.kind === 'registered-key')
  const on = (...states) => [...new Set(checks.filter((c) => states.includes(c.state)).map((c) => c.network))]
  const registered = on('match', 'differs')
  const unread = on('unreadable').filter((n) => !registered.includes(n))
  const lines = []
  if (registered.length > 0) {
    lines.push(
      `The key registered on ${registered.join(' and ')} stays registered. Other members keep locking terms with that one.`
    )
  }
  if (unread.length > 0) lines.push(`We could not check ${unread.join(' and ')}. If a key is registered there, it stays registered.`)
  if (lines.length === 0) {
    lines.push(
      'No key is registered for your account yet. A switch does not register one, but the key in use may be registered when you next use private terms.'
    )
  }
  return lines.join(' ')
}

function savedNote(key, inUse) {
  if (key.seedId && key.seedId === inUse?.seedId) return 'A second copy of the key in use.'
  const date = key.addedAt && new Date(key.addedAt)
  const saved = date && !Number.isNaN(date.getTime()) ? `Saved ${date.toLocaleDateString()}` : 'Saved'
  return key.seedId ? saved : `${saved}. Not identified yet. It may not open.`
}

/** Reads names only, and opens nothing. `null` when the list cannot be read. */
function readSavedKeys(account, credentialId) {
  if (!credentialId) return { inUse: null, saved: [] }
  try {
    return listSavedKeys({ account, credentialId })
  } catch {
    return null
  }
}

function SavedKeys({ keys, onSwitch }) {
  if (!keys) {
    return (
      <p className="encryption-phrase__note" role="note">
        The list of keys saved in this browser could not be read. Do not clear this browser’s data.
      </p>
    )
  }
  if (keys.saved.length === 0) return null
  return (
    <div className="encryption-phrase__saved">
      <h4 id="encryption-phrase-saved">Keys saved in this browser</h4>
      <p className="section-description">
        This passkey has more than one encryption key here. The one in use locks new things and opens your Bitcoin
        wallet.
      </p>
      <ul role="list" aria-labelledby="encryption-phrase-saved" className="encryption-phrase__keys">
        {keys.inUse && (
          <li>
            <span className="encryption-phrase__key">
              <strong>{keyName(keys.inUse.seedId)}</strong>
              <span>In use</span>
            </span>
          </li>
        )}
        {keys.saved.map((key) => (
          <li key={key.ref}>
            <span className="encryption-phrase__key">
              <strong>{labelOf(key, keys.saved)}</strong>
              <span>{savedNote(key, keys.inUse)}</span>
            </span>
            <button
              type="button"
              className="key-action-btn secondary"
              aria-haspopup="dialog"
              aria-label={`Switch to ${labelOf(key, keys.saved)}`}
              onClick={() => onSwitch({ ...key, label: labelOf(key, keys.saved) })}
            >
              Switch
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function SwitchSide({ title, side, children }) {
  return (
    <section className="encryption-phrase__side" aria-label={title}>
      <h4>{title}</h4>
      {side && <strong>{keyName(side.seedId)}</strong>}
      {side ? (
        <ul className="action-sheet__list">
          <CheckLines checks={side.checks} />
        </ul>
      ) : (
        children
      )}
    </section>
  )
}

function SwitchReview({ prepared }) {
  return (
    <>
      <p key="review" className="action-sheet__text" role="status" tabIndex={-1} ref={takeFocus}>
        Nothing has changed yet. This is what we found about each key:
      </p>
      <div className="encryption-phrase__sides">
        <SwitchSide title="In use now" side={prepared.current}>
          <p className="action-sheet__text">
            {prepared.currentUnopened
              ? 'This passkey cannot open this key any more. It is kept, but we could not check it.'
              : 'No key is in use here.'}
          </p>
        </SwitchSide>
        <SwitchSide title="Switch to" side={prepared.chosen} />
      </div>
      <p className="action-sheet__text">What changes in this browser:</p>
      <ul className="action-sheet__list">
        <li>
          Bitcoin: your wallet closes. Unlock it again to open the other key’s wallet. Any bitcoin in the current
          wallet stays there. Switch back to use it.{' '}
          {NO_BITCOIN_CHECK}
        </li>
        <li>
          Backup: new backups are locked with the other key. It cannot replace a backup it does not open.
        </li>
        <li>
          Private terms and saved codes: new ones you lock use the other key. Older ones still open while both keys are
          saved here.
        </li>
        <li>FairWins tabs already open in this browser close their Bitcoin wallet and ask for your passkey again.</li>
      </ul>
      <p className="action-sheet__text">
        What does not change: no key is deleted, and a switch sends nothing to a network. {registeredKeyLine(prepared)}
      </p>
    </>
  )
}

export default function EncryptionPhrasePanel() {
  const { address, loginMethod } = useWallet() || {}
  const [sheet, setSheet] = useState(null) // null | 'show' | 'restore' | 'switch'
  const [words, setWords] = useState(null)
  const [typed, setTyped] = useState('')
  const [checks, setChecks] = useState(null)
  const [result, setResult] = useState(null) // { outcome, otherKey }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState(null) // the saved key a switch is about
  const [prepared, setPrepared] = useState(null)
  const [switched, setSwitched] = useState(false)
  const [unsettled, setUnsettled] = useState(null) // the refusal about Bitcoin sends, while it is on screen
  const [acceptedSends, setAcceptedSends] = useState([]) // the ones the member read about and went on from
  // The list is read while rendering. Another tab can change it.
  const [, redraw] = useState(0)
  useEffect(() => onSavedKeysChange(() => redraw((n) => n + 1)), [])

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
    setTarget(null)
    setPrepared(null)
    setSwitched(false)
    setUnsettled(null)
    setAcceptedSends([])
  }

  const run = async (work, done) => {
    setBusy(true)
    setError(null)
    setUnsettled(null)
    try {
      done(await work())
    } catch (err) {
      if (err?.sends) setUnsettled({ message: messageFor(err), sends: err.sends })
      else setError(messageFor(err))
    } finally {
      setBusy(false)
    }
  }
  const show = () => run(() => readSeedPhrase({ account: address, credentialId }), setWords)
  const check = () => run(() => checkSeedPhrase({ account: address, phrase: typed }), setChecks)
  const restore = () => run(() => restoreSeedPhrase({ account: address, credentialId, phrase: typed }), setResult)
  // The same step again, now with what the member has read. Asked again if another send turns up.
  const goOn = (accepted = acceptedSends) =>
    prepared
      ? run(() => applyKeySwitch({ plan: prepared.plan, acceptedSends: accepted }), () => setSwitched(true))
      : run(() => prepareKeySwitch({ account: address, credentialId, ref: target.ref, acceptedSends: accepted }), setPrepared)
  const switchAnyway = () => {
    setAcceptedSends(unsettled.sends)
    goOn(unsettled.sends)
  }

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
        {nativeCapability(NATIVE_CAPABILITIES.PASSKEY_PRF).state !== 'available' ? (
          <NativeCapabilityNotice capability={NATIVE_CAPABILITIES.PASSKEY_PRF} />
        ) : prfCapable === false ? (
          <p className="encryption-phrase__note" role="note">
            This passkey cannot hold an encryption key. Sign in with a passkey that can, on a device that supports it.
          </p>
        ) : (
          <>
            <div className="key-actions">
              <button type="button" className="key-action-btn secondary" aria-haspopup="dialog" onClick={() => setSheet('show')}>
                Show my phrase
              </button>
              <button type="button" className="key-action-btn secondary" aria-haspopup="dialog" onClick={() => setSheet('restore')}>
                Restore from a phrase
              </button>
            </div>
            <SavedKeys
              keys={readSavedKeys(address, credentialId)}
              onSwitch={(key) => {
                setTarget(key)
                setSheet('switch')
              }}
            />
          </>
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
            {result.keptUnopened && (
              <p className="action-sheet__text">
                This passkey could not open the key that was here before. That key was kept, not deleted.
              </p>
            )}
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

      <ActionSheet open={sheet === 'switch'} onClose={close} title="Switch encryption key" closeDisabled={busy}>
        {switched && (
          <>
            <p key="switched" className="action-sheet__text" role="status" tabIndex={-1} ref={takeFocus}>
              This browser now uses {keyName(prepared.chosen.seedId)} for this account.
              {prepared.plan.keep ? ' The key you used before is still saved here.' : ''}
              {acceptedSends.length > 0 ? ' If your earlier Bitcoin send has not confirmed, it can still go through. Do not send it again.' : ''}
            </p>
            <div className="action-sheet__actions">
              <button type="button" className="btn btn-primary" onClick={close}>
                Done
              </button>
            </div>
          </>
        )}
        {!switched && (
          <>
            {prepared ? (
              <SwitchReview prepared={prepared} />
            ) : (
              <>
                <p className="action-sheet__text">
                  You are about to use {target?.label} in this browser instead of the key in use. We open both
                  keys with your passkey and compare them with what your account has published. You decide after that.
                </p>
                <p className="action-sheet__warn">
                  If you have not written down the key in use, close this and choose Show my phrase first.
                </p>
              </>
            )}
            {problem}
            {unsettled && (
              <p className="action-sheet__warn" role="alert" tabIndex={-1} ref={takeFocus}>
                {unsettled.message}
              </p>
            )}
            <div className="action-sheet__actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              {/* Two buttons, so a second tap on the first cannot also be the answer to the warning. */}
              {unsettled ? (
                <button key="anyway" type="button" className="btn btn-primary" onClick={switchAnyway}>
                  Switch anyway
                </button>
              ) : (
                <button key="go" type="button" className="btn btn-primary" onClick={() => goOn()} disabled={busy}>
                  {busy
                    ? prepared
                      ? 'Switching…'
                      : 'Checking both keys…'
                    : prepared
                      ? 'Switch to this key'
                      : 'Check both with my passkey'}
                </button>
              )}
            </div>
          </>
        )}
      </ActionSheet>
    </>
  )
}
