import { useEffect, useState } from 'react'
import { useWallet } from '../../hooks/useWalletManagement'
import { checkSeedPhrase, readSeedPhrase, restoreSeedPhrase } from '../../lib/passkey/encryption'
import { applyKeySwitch, prepareKeySwitch, registerThenSwitch } from '../../lib/passkey/keySwitch'
import { listSavedKeys } from '../../lib/passkey/prfKeys'
import { keyName } from '../../lib/passkey/keyName'
import { accountKeyIsPasskeys, passkeyKeyName } from '../../lib/passkey/passkeyKey'
import { passkeyKind } from '../../lib/passkey/credentials'
import { PASSKEY_KINDS } from '../../lib/passkey/userHandle'
import { onSavedKeysChange } from '../../lib/passkey/seedChange'
import { sessionCredential } from '../../lib/passkey/sessionCredential'
import { nativeCapability, NATIVE_CAPABILITIES } from '../../lib/native/runtime'
import NativeCapabilityNotice from '../native/NativeCapabilityNotice'
import AccordionSection from './AccordionSection'
import ActionSheet from './ActionSheet'
import KeyRegistrationStatus, { LeftBehind, RegistrationTerms, SEEN_BY } from './KeyRegistrationStatus'
import { keyUseCopy } from './keyUseCopy'
import { offeredKeyUses } from '../../lib/passkey/keyUses'
import { registerLabel } from './registerLabel'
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
 * That works the same way: both keys are checked and shown side by side before anything changes. A
 * switch first registers the chosen key, so that the account's other devices can see it (B-040).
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
  if (['EncryptionUnavailable', 'RecoveryPhraseError', 'KeySwitchRefused', 'KeyRegistrationError'].includes(err?.name)) return err.message
  return 'That did not work. Nothing was changed. Try again.'
}

/**
 * Each step replaces the button that was pressed, which would drop focus out of the dialog. The new
 * step's first element takes it instead, and a screen reader reads that element out.
 */
const takeFocus = (el) => el?.focus()

function CheckLines({ checks }) {
  return checks.map((c) => <li key={`${c.kind}:${c.network ?? ''}`}>{checkLine(c)}</li>)
}

function Checks({ checks }) {
  const { bitcoinUnchecked } = keyUseCopy()
  return (
    <ul className="action-sheet__list">
      <CheckLines checks={checks} />
      {bitcoinUnchecked && <li>{bitcoinUnchecked}</li>}
    </ul>
  )
}

/**
 * How the list, its button and the sheet call a saved key. Those without a name are numbered in the
 * order they are listed, so no two buttons say the same.
 */
function labelOf(key, saved) {
  if (key.seedId) return keyName(key.seedId)
  return `Unnamed key ${saved.filter((k) => !k.seedId).findIndex((k) => k.ref === key.ref) + 1}`
}

/** What stays true for the account when this browser switches and nothing is registered. */
function UnregisteredTerms({ prepared }) {
  const { reasons } = prepared.registration
  const other = prepared.chosen.checks.filter((c) => c.kind === 'registered-key' && c.state === 'differs').map((c) => c.network)
  return (
    <>
      <p className="action-sheet__warn">
        This switch cannot be registered now. {reasons.join(' ')} You can switch this browser only.
      </p>
      <p className="action-sheet__text">If you do:</p>
      <ul className="action-sheet__list">
        <li>
          Your other devices do not learn of it. They may still {keyUseCopy().useEarlier}, without a warning.
        </li>
        {other.length > 0 && (
          <li>
            The key registered on {other.join(' and ')} stays registered.
            {offeredKeyUses().wagers && ' Other members keep locking private terms with that one.'}
          </li>
        )}
        <li>When this key can be registered, you can do it on the Encryption key phrase card.</li>
      </ul>
    </>
  )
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
  // The key a passkey makes is set aside unused when it does not fit what the account shows (B-040).
  const intro = keys.inUse
    ? `This passkey has more than one encryption key here. ${keyUseCopy().inUse}`
    : 'No key is in use here yet. Choose Switch to compare a saved key with what your account has published. You decide after that.'
  return (
    <div className="encryption-phrase__saved">
      <h4 id="encryption-phrase-saved">Keys saved in this browser</h4>
      <p className="section-description">{intro}</p>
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

function SwitchReview({ prepared, registered }) {
  const { registration } = prepared
  const { bitcoin, backup, wagers } = offeredKeyUses()
  const copy = keyUseCopy()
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
        {bitcoin && (
          <li>
            Bitcoin: your wallet closes. Unlock it again to open the other key’s wallet. Any bitcoin in the current
            wallet stays there. Switch back to use it. {copy.bitcoinUnchecked}
          </li>
        )}
        {backup && (
          <li>
            Backup: new backups are locked with the other key. It cannot replace a backup it does not open.
          </li>
        )}
        {wagers && (
          <li>
            Private terms and saved codes: new ones you lock use the other key. Older ones still open while both keys are
            saved here.
          </li>
        )}
        {!bitcoin && !backup && !wagers && (
          <li>New data you lock uses the other key. Older data still opens while both keys are saved here.</li>
        )}
        <li>{copy.tabs}</li>
        {registration.state === 'registered' && registration.left.length > 0 && <LeftBehind networks={registration.left} />}
      </ul>
      {registration.state === 'needed' && (
        <RegistrationTerms registration={registration} seedId={prepared.chosen.seedId} done={registered} />
      )}
      {registration.state === 'unavailable' && <UnregisteredTerms prepared={prepared} />}
      <p className="action-sheet__text">
        {registration.state === 'needed' &&
          'This browser switches after the registration is confirmed. If it is not, this browser keeps the key it has. '}
        {registration.state === 'registered' && 'This key is already registered, so nothing is sent to a network. '}
        No key is deleted.
      </p>
    </>
  )
}

/** After a switch: what the account's other devices know now. */
function switchedLine({ prepared, registered, unsettled }) {
  const { registration } = prepared
  if (registration.state === 'registered' || registration.targets.some((t) => registered.includes(t.chainId))) {
    return ` It is the registered key. ${SEEN_BY} To use it there, restore it from its phrase.`
  }
  if (unsettled) {
    return (
      ` We do not know yet whether it was registered. Until it is, your other devices may still ${keyUseCopy().useEarlier}. ` +
      'The Encryption key phrase card shows when it is confirmed.'
    )
  }
  return (
    ` It is not registered, so your other devices do not know about it. They may still ${keyUseCopy().useEarlier}. ` +
    'When it can be registered, you can do it on the Encryption key phrase card.'
  )
}

export default function EncryptionPhrasePanel() {
  const { address, loginMethod, sendCalls } = useWallet() || {}
  const [sheet, setSheet] = useState(null) // null | 'show' | 'restore' | 'switch'
  const [words, setWords] = useState(null)
  const [typed, setTyped] = useState('')
  const [checks, setChecks] = useState(null)
  const [result, setResult] = useState(null) // { outcome, otherKey }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState(null) // the saved key a switch is about
  const [prepared, setPrepared] = useState(null)
  const [switchOnly, setSwitchOnly] = useState(null) // 'chosen' | 'unsettled': this browser alone
  const [switched, setSwitched] = useState(false)
  const [unsettled, setUnsettled] = useState(null) // the refusal about Bitcoin sends, while it is on screen
  const [registered, setRegistered] = useState([]) // chain ids confirmed while this sheet is open
  const [notRegistered, setNotRegistered] = useState(null) // why the last registration did not finish
  const [acceptedSends, setAcceptedSends] = useState([]) // the ones the member read about and went on from
  // The list is read while rendering. Another tab can change it.
  const [, redraw] = useState(0)
  useEffect(() => onSavedKeysChange(() => redraw((n) => n + 1)), [])

  if (loginMethod !== 'passkey' || !address) return null

  const { credentialId, prfCapable } = sessionCredential(address)
  const keys = readSavedKeys(address, credentialId)
  // True only of the key the passkey makes: after a switch the one in use lives here and nowhere else.
  const makes = passkeyKind(credentialId) === PASSKEY_KINDS.FIRST
  const madeKey = makes ? passkeyKeyName(credentialId) : null
  // Made here and set aside: something showed another key, or could not be read.
  const setAside = Boolean(madeKey) && !keys?.inUse && Boolean(keys?.saved.some((k) => k.seedId === madeKey))
  const makesKeyInUse = makes && Boolean(keys) && !setAside && (!keys.inUse || (Boolean(madeKey) && keys.inUse.seedId === madeKey))
  const differs = checks?.some((c) => c.state === 'differs')
  const copy = keyUseCopy()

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
    setRegistered([])
    setNotRegistered(null)
    setSwitchOnly(null)
  }

  const run = async (work, done) => {
    setBusy(true)
    setError(null)
    setUnsettled(null)
    setNotRegistered(null)
    try {
      done(await work())
    } catch (err) {
      if (err?.sends) setUnsettled({ message: messageFor(err), sends: err.sends })
      else if (err?.name === 'KeyRegistrationError') setNotRegistered(err)
      else setError(messageFor(err))
    } finally {
      setBusy(false)
    }
  }
  const show = () => run(() => readSeedPhrase({ account: address, credentialId }), setWords)
  const check = () => run(() => checkSeedPhrase({ account: address, phrase: typed }), setChecks)
  const restore = () => run(() => restoreSeedPhrase({ account: address, credentialId, phrase: typed }), setResult)
  // The same step again, now with what the member has read. Asked again if another send turns up.
  // `only`: this browser and no registration. `again`: they waited, and chose to send another one.
  const goOn = ({ accepted = acceptedSends, only = switchOnly, again = false } = {}) => {
    if (!prepared) return run(() => prepareKeySwitch({ account: address, credentialId, ref: target.ref, acceptedSends: accepted }), setPrepared)
    if (only) return run(() => applyKeySwitch({ plan: prepared.plan, acceptedSends: accepted }), () => setSwitched(true))
    const done = [...registered]
    const onRegistered = (chainId) => {
      done.push(chainId)
      setRegistered([...done])
    }
    return run(
      () => registerThenSwitch({ prepared, registered, acceptedSends: accepted, sendCalls, again, onRegistered }),
      (result) => setSwitched(result.switched)
    )
  }
  const switchAnyway = () => {
    setAcceptedSends(unsettled.sends)
    goOn({ accepted: unsettled.sends })
  }
  const switchThisBrowserOnly = () => {
    setSwitchOnly(notRegistered?.code === 'unsettled' ? 'unsettled' : 'chosen')
    goOn({ only: true })
  }
  const registration = prepared?.registration
  const next = registration?.targets.find((t) => !registered.includes(t.chainId))

  const problem = error && (
    <p className="action-sheet__notice action-sheet__notice--error" role="alert">
      {error}
    </p>
  )

  return (
    <>
      <AccordionSection id="encryption-phrase" title="Encryption key phrase" summary="Move your encryption key to another device">
        <p className="section-description">
          {copy.opens}{' '}
          {makesKeyInUse
            ? `Your passkey makes it, on any device where the passkey syncs and that supports this. ${copy.holders}, ` +
              'and removing the passkey from your account does not undo that. Write the key down as 28 words in case ' +
              'you lose the passkey.'
            : setAside
              ? 'This browser has none in use. Your account may use a different key from the one your passkey makes, so ' +
                'that one was not used. Restore the other key from its phrase, or compare the saved key below.'
              : 'It is saved only in the browser or app where it was set up, and it does not follow your passkey. Write it ' +
              'down as 28 words to restore it somewhere else.'}
        </p>
        {makes && !makesKeyInUse && (
          <p className="section-description">
            Your passkey also makes a key by itself{madeKey ? `, ${keyName(madeKey)}` : ''}. {copy.madeKeyHolders}, and
            removing the passkey from your account does not undo that.
          </p>
        )}
        {makesKeyInUse && keys.inUse && (
          <p className="section-description">
            In use here: {keyName(keys.inUse.seedId)}. Your other devices show the same name if they use the same key.
          </p>
        )}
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
            <KeyRegistrationStatus
              account={address}
              keys={keys}
              switchedAway={keys?.saved.length > 0 || (accountKeyIsPasskeys(credentialId) && !makesKeyInUse)}
            />
            <SavedKeys
              keys={keys}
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
              {copy.words} Make sure nobody can see your screen. We never ask you for them.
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
                This account has also used another encryption key. If you restore this one here, {copy.restoreOther},
                unless it already uses another. What the other key locked stays locked.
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
              {switchedLine({ prepared, registered, unsettled: switchOnly === 'unsettled' })}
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
              <SwitchReview prepared={prepared} registered={registered} />
            ) : (
              <>
                <p className="action-sheet__text">
                  {keys?.inUse
                    ? `You are about to use ${target?.label} in this browser instead of the key in use. We open both keys with your passkey and compare them with what your account has published. You decide after that.`
                    : `You are about to use ${target?.label} in this browser. We open it with your passkey and compare it with what your account has published. You decide after that.`}
                </p>
                {keys?.inUse && (
                  <p className="action-sheet__warn">
                    If you have not written down the key in use, close this and choose Show my phrase first.
                  </p>
                )}
              </>
            )}
            {problem}
            {notRegistered && (
              <p className="action-sheet__warn" role="alert" tabIndex={-1} ref={takeFocus}>
                {notRegistered.message} This browser has not switched.
                {notRegistered.code !== 'changed' &&
                  ` You can also switch this browser only. Your other devices may then still ${copy.useEarlier}, without a warning.`}
              </p>
            )}
            {unsettled && (
              <p className="action-sheet__warn" role="alert" tabIndex={-1} ref={takeFocus}>
                {registered.length > 0 && !next ? `${keyName(prepared.chosen.seedId)} is registered, but this browser has not switched yet. ` : ''}
                {unsettled.message}
              </p>
            )}
            {error && registered.length > 0 && (
              <p className="action-sheet__warn">
                {keyName(prepared.chosen.seedId)} is registered, but this browser still uses the key it had. You can close
                this and choose Switch again. Nothing more has to be sent.
              </p>
            )}
            <div className="action-sheet__actions">
              <button type="button" className="btn" onClick={close} disabled={busy}>
                Cancel
              </button>
              {notRegistered && notRegistered.code !== 'changed' && (
                <button key="only" type="button" className="btn" onClick={switchThisBrowserOnly}>
                  Switch this browser only
                </button>
              )}
              {/* Two buttons, so a second tap on the first cannot also be the answer to the warning. */}
              {unsettled ? (
                <button key="anyway" type="button" className="btn btn-primary" onClick={switchAnyway}>
                  Switch anyway
                </button>
              ) : registration?.state === 'unavailable' ? (
                <button key="only-now" type="button" className="btn btn-primary" onClick={switchThisBrowserOnly} disabled={busy}>
                  {busy ? 'Switching…' : 'Switch this browser only'}
                </button>
              ) : (
                notRegistered?.code !== 'changed' && (
                  <button
                    key={notRegistered?.canSendAgain ? 'again' : 'go'}
                    type="button"
                    className="btn btn-primary"
                    onClick={() => goOn({ again: Boolean(notRegistered?.canSendAgain) })}
                    disabled={busy}
                  >
                    {next
                      ? registerLabel({
                          busy,
                          problem: notRegistered,
                          network: next.network,
                          andSwitch: registration.targets.length === registered.length + 1,
                        })
                      : busy
                        ? prepared
                          ? 'Switching…'
                          : keys?.inUse
                            ? 'Checking both keys…'
                            : 'Checking the key…'
                        : prepared
                          ? 'Switch to this key'
                          : keys?.inUse
                            ? 'Check both with my passkey'
                            : 'Check it with my passkey'}
                  </button>
                )
              )}
            </div>
          </>
        )}
      </ActionSheet>
    </>
  )
}
