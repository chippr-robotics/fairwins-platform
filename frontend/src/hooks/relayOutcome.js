/**
 * What a calling flow does with a relayed write's answer (B-054). Only a settled request goes on to
 * the success path: "accepted, not confirmed yet" and "time limit passed" are neither success nor
 * failure, and are thrown as the unresolved outcome every surface already shows without a blind retry.
 */
import { OUTCOME_UNRESOLVED } from '../lib/chains/receiptOutcome'

export const RELAY_PENDING_MESSAGE =
  'Your request was accepted and is not confirmed on the network yet. It can still go through. Check your history before you do this again.'

export const RELAY_EXPIRED_MESSAGE =
  'We could not confirm your request before its time limit. Check your history before you do this again.'

export function throwUnlessSettled(result) {
  if (result?.error) throw result.error
  if (result?.via !== 'relay' || (result.status !== 'pending' && result.status !== 'expired')) return result
  const message = result.status === 'pending' ? RELAY_PENDING_MESSAGE : RELAY_EXPIRED_MESSAGE
  const error = new Error(message)
  error.code = OUTCOME_UNRESOLVED
  error.shortMessage = message
  error.userMessage = message
  // The request is still kept: the same button, or the standing notice, comes back to it.
  error.resumable = true
  throw error
}
