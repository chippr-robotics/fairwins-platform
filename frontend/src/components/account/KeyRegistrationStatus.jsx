import { useCallback, useEffect, useState } from 'react'
import { useWallet } from '../../hooks/useWalletManagement'
import { keyName } from '../../lib/passkey/keyName'
import { planRegistration, registeredKeyStatus, registerKey, stopShowingSent } from '../../lib/passkey/keyRegistration'
import { offeredKeyUses } from '../../lib/passkey/keyUses'
import ActionSheet from './ActionSheet'
import { keyUseCopy } from './keyUseCopy'
import { registerLabel } from './registerLabel'

/** An app version from before registered switches looks at the registry only where it holds no key. */
export const SEEN_BY = 'Your other devices can see that, if they have this version of FairWins or a later one.'

const list = (names) => names.join(' and ')
const newlyDone = (targets, done) => targets.filter((t) => done.includes(t.chainId)).map((t) => t.network)

function feeLine({ sponsored, empty, symbol }) {
  if (!sponsored) return `Your account pays the network fee, in ${symbol}.`
  if (empty) return `FairWins pays the network fee. Your account has no ${symbol}, so if FairWins cannot pay, the registration does not go through.`
  return `FairWins pays the network fee. If that is not possible, your account pays it in ${symbol}.`
}

/** What the member signs, what it shows the world, and who pays. Shown before every registration. */
export function RegistrationTerms({ registration, seedId, done = [] }) {
  const next = registration.targets.filter((t) => !done.includes(t.chainId))
  const copy = keyUseCopy()
  return (
    <>
      <p className="action-sheet__text">What is sent to a network:</p>
      <ul className="action-sheet__list">
        {newlyDone(registration.targets, done).map((network) => (
          <li key={network}>
            Done: {keyName(seedId)} is registered on {network}.
          </li>
        ))}
        {next.map((t) => (
          <li key={t.chainId}>
            One transaction on {t.network} registers {keyName(seedId)} for your account
            {t.published === '0x' ? '. No key is registered there yet.' : ', in place of the key registered there now.'}{' '}
            {feeLine(t)}{' '}
            You confirm it with your passkey.
          </li>
        ))}
        <li>
          Registering is public. Anyone can see the public part of this key, and that your account registered it.{' '}
          {copy.notShown} The same transaction records, for anyone to see, the date and the version of our Terms that
          apply, as your acknowledgment of them.
        </li>
        {offeredKeyUses().wagers && (
          <li>
            Private terms: from then on, other members lock new ones with this key. A device that does not have this key
            cannot open those.
          </li>
        )}
        <li>
          Your other devices do not switch by themselves. Those with this version of FairWins or a later one notice that
          another key is registered, and warn you or stop to ask. One with an older version can go on {copy.usingEarlier}{' '}
          without a warning. To use this key there, restore it from its phrase.
        </li>
        {registration.left.length > 0 && <LeftBehind networks={registration.left} />}
      </ul>
    </>
  )
}

export function LeftBehind({ networks }) {
  return (
    <li>
      The key registered on {list(networks)} stays registered, because passkeys cannot send transactions there from this
      app. Your devices then see two different keys, and warn you or stop to ask, except those with an older version of
      FairWins.
    </li>
  )
}

/** The words for a key that differs, wherever it is said. */
function otherKeyLine({ network, seedId }, saved) {
  const which = seedId ? `${keyName(seedId)} is` : 'Another encryption key is'
  const here = saved.some((k) => k.seedId === seedId && seedId)
  return (
    `${which} registered for your account on ${network}. ` +
    (offeredKeyUses().wagers ? 'Other members lock private terms with that one. ' : '') +
    (here
      ? 'To use it here, choose Switch beside it.'
      : 'If you switched on another device, restore that key here from its phrase.')
  )
}

/** One line for a registration that was sent and has no known outcome (`age`, see `registeredKeyStatus`). */
function sentLine({ seedId, chainId, at, age }, { checks, inUse }) {
  const key = keyName(seedId)
  const network = checks.find((c) => c.chainId === chainId)?.network ?? 'a network'
  const replaces = seedId === inUse ? '' : ` If it does, ${key} becomes the registered key.`
  if (age === 'expired') {
    // It may have arrived and been replaced since: the registry shows only the last one.
    return `${key} is not the key registered on ${network} now. The registration we sent there earlier is no longer expected.`
  }
  if (age === 'late') {
    return (
      `We sent a registration of ${key} on ${network} on ${new Date(at).toLocaleString()} and have not seen it arrive. It may ` +
      `never go through, but it still can.${replaces}`
    )
  }
  return (
    `We sent a registration of ${key} on ${network} and do not know yet whether it went through.${replaces} Check again ` +
    'before you send another. Until it is confirmed, your other devices may not know about it.'
  )
}

/**
 * On the card for as long as it is true: the key in use here is not the one the account shows, or a
 * registration has no known outcome. Survives a reload, and is where either one is finished (B-040).
 */
export default function KeyRegistrationStatus({ account, keys, switchedAway }) {
  const { sendCalls } = useWallet()
  const inUse = keys?.inUse?.seedId
  const [found, setFound] = useState(null) // { for: seedId, status } | { for: seedId, problem: string|null }
  const [turn, setTurn] = useState(0)
  // What the sheet offers, with the key it is about. Another tab can switch while the sheet is open.
  const [plan, setPlan] = useState(null)
  const [done, setDone] = useState([])
  const [problem, setProblem] = useState(null)
  const [busy, setBusy] = useState(false)
  const checkAgain = useCallback(() => setTurn((n) => n + 1), [])

  useEffect(() => {
    if (!inUse) return undefined
    let current = true
    registeredKeyStatus({ account, seedId: inUse }).then(
      (status) => current && setFound({ for: inUse, status }),
      (err) => current && setFound({ for: inUse, problem: err?.name === 'KeyRegistrationError' ? err.message : 'We could not check which key is registered on any network.' })
    )
    return () => {
      current = false
    }
  }, [account, inUse, turn])

  // An answer about the key that was in use before says nothing about this one.
  const { status, problem: unchecked } = (inUse && found?.for === inUse && found) || {}
  const checks = status?.checks ?? []
  const sent = status?.sent ?? []
  const where = (state) => checks.filter((c) => c.state === state)
  const unread = where('unreadable').map((c) => c.network)
  const nowhere = where('match').length === 0 && where('differs').length === 0
  const lines = [
    ...sent.map((s) => sentLine(s, { checks, inUse })),
    ...where('differs').map((c) => otherKeyLine(c, keys.saved)),
    ...(status && nowhere && switchedAway && unread.length === 0
      ? [`The key in use here is not registered, so your other devices do not know about it. They may ${keyUseCopy().useAnother}.`]
      : []),
    ...(unchecked ? [unchecked] : []),
    ...(unread.length > 0 ? [`We could not check which key is registered on ${list(unread)}.`] : []),
  ]
  const canRegister = Boolean(status) && (where('differs').length > 0 || (nowhere && unread.length === 0))
  const canStop = sent.some((s) => s.age !== 'waiting')

  const close = () => {
    setPlan(null)
    setDone([])
    setProblem(null)
    checkAgain()
  }
  const stopShowing = () => {
    try {
      stopShowingSent({ account, sent })
    } catch {
      /* The record could not be changed. Looking again shows what it says. */
    }
    checkAgain()
  }
  const offer = async () => {
    setBusy(true)
    try {
      const offered = await planRegistration({ account, checks })
      setPlan({ ...offered, seedId: inUse, publicKey: status.publicKey, on: where('match').map((c) => c.network) })
    } finally {
      setBusy(false)
    }
  }
  const next = plan?.targets.find((t) => !done.includes(t.chainId))
  const moved = Boolean(next) && !busy && plan.seedId !== inUse
  const register = async (again) => {
    setBusy(true)
    setProblem(null)
    try {
      await registerKey({ account, target: next, seedId: plan.seedId, publicKey: plan.publicKey, sendCalls, again })
      setDone([...done, next.chainId])
    } catch (err) {
      setProblem(
        err?.name === 'KeyRegistrationError'
          ? err
          : { message: 'That did not work, and we do not know whether it was sent. Check again before you try once more.' }
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {lines.length > 0 && (
        <div className="encryption-phrase__registration" role="group" aria-label="Registered key">
          {lines.map((line) => (
            <p key={line} className="encryption-phrase__note" role="note">
              {line}
            </p>
          ))}
          <div className="key-actions">
            <button type="button" className="key-action-btn secondary" onClick={checkAgain}>
              Check again
            </button>
            {canStop && (
              <button type="button" className="key-action-btn secondary" onClick={stopShowing}>
                Stop showing the registration we sent
              </button>
            )}
            {canRegister && (
              <button type="button" className="key-action-btn secondary" aria-haspopup="dialog" onClick={offer} disabled={busy}>
                Register {keyName(inUse)}
              </button>
            )}
          </div>
        </div>
      )}

      <ActionSheet open={Boolean(plan)} onClose={close} title="Register this key" closeDisabled={busy}>
        {plan && !next && plan.state === 'needed' && (
          <p className="action-sheet__text" role="status" tabIndex={-1} ref={(el) => el?.focus()}>
            {keyName(plan.seedId)} is now registered on {list(newlyDone(plan.targets, done))}. {SEEN_BY}
          </p>
        )}
        {moved ? (
          <p className="action-sheet__warn" role="alert">
            This browser does not use {keyName(plan.seedId)} any more, maybe because of a switch in another tab. Close this
            and look at the card again.
          </p>
        ) : (
          next && <RegistrationTerms registration={plan} seedId={plan.seedId} done={done} />
        )}
        {plan?.state === 'registered' && (
          <>
            <p className="action-sheet__text">
              {keyName(plan.seedId)} is already registered on {list(plan.on)}. There is nothing
              to send.
            </p>
            {plan.left.length > 0 && (
              <ul className="action-sheet__list">
                <LeftBehind networks={plan.left} />
              </ul>
            )}
          </>
        )}
        {plan?.state === 'unavailable' && (
          <p className="action-sheet__text">This key cannot be registered now. {plan.reasons.join(' ')}</p>
        )}
        {problem && (
          <p className="action-sheet__notice action-sheet__notice--error" role="alert">
            {problem.message}
          </p>
        )}
        <div className="action-sheet__actions">
          <button type="button" className="btn" onClick={close} disabled={busy}>
            {next ? 'Cancel' : 'Done'}
          </button>
          {next && !moved && (
            <button type="button" className="btn btn-primary" onClick={() => register(Boolean(problem?.canSendAgain))} disabled={busy}>
              {registerLabel({ busy, problem, network: next.network })}
            </button>
          )}
        </div>
      </ActionSheet>
    </>
  )
}
