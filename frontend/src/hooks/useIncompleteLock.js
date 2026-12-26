import { useCallback, useState } from 'react'
import { incompleteOutcomeMessage } from '../lib/chains/receiptOutcome'

/**
 * Spec 126: after part of a transaction may have taken effect, a second tap must not send again.
 *
 * `note(err)` in the submit's catch returns the member sentence for an incomplete outcome (and
 * locks), or `null` for every other error (and does nothing, so the ordinary retry stays). Disable
 * every sending control while `locked`.
 *
 * `inputKey` is a string of what the MEMBER controls. Changing it, or remounting the form, releases
 * the lock. Leave out anything the app refreshes by itself, or a refresh would release it.
 * The key is taken on the render after `note`, so a catch may clear its inputs in the same tick.
 */
export function useIncompleteLock(inputKey) {
  // null = open. `{ key: undefined }` = locked, key not taken yet.
  const [lock, setLock] = useState(null)
  if (lock) {
    if (lock.key === undefined) setLock({ key: inputKey })
    else if (lock.key !== inputKey) setLock(null)
  }
  const note = useCallback((err) => {
    const message = incompleteOutcomeMessage(err)
    if (message) setLock({ key: undefined })
    return message
  }, [])
  return { locked: lock !== null && (lock.key === undefined || lock.key === inputKey), note }
}
