/**
 * Passkey batch executor (spec 041) — fulfills WalletContext.sendCalls for
 * passkey sessions: one WebAuthn ceremony authorizes the WHOLE batch (FR-016),
 * routed per the submission decision table, tracked to an honest terminal
 * state (FR-017).
 *
 * First-action activation (FR-007): viem's smart-account plumbing includes the
 * factory initCode automatically while the account is counterfactual — the
 * user never sees a separate "deploy" step.
 */

import { knownCredentials, isTransactComplete } from './credentials'
import { buildAccount, buildAction, resolveOwnerIndex, CredentialRecordIncomplete } from './smartAccount'
import {
  chooseRoute,
  defaultRelayerProbe,
  defaultBundlerProbe,
  trackToInclusion,
  LIFECYCLE,
  SubmissionUnavailable,
} from './submission'
import { getNetwork } from '../../config/networks'
import { OUTCOME_UNRESOLVED } from '../chains/receiptOutcome'
import { isSponsorshipUnavailable, refusedOutright } from './sendError'

/**
 * @param {object} opts
 *   chainId, address       the active session identity
 *   calls                  [{ target|to, data, value? }]
 *   intent                 optional { intentCapable, submitIntent } — provided by
 *                          action-specific callers (intentSigner.js) when the
 *                          batch corresponds to an 035 action; plain batches
 *                          (account management, unsupported actions) go UserOp.
 *   accountNative          true for controller/upgrade ops (row 2)
 *   beforeSend             called after the ceremony and before the UserOp is sent; throwing stops it
 *   onState                lifecycle observer (UI progress)
 *   deps                   injectable clients for tests
 */
export async function sendPasskeyBatch({
  chainId,
  address,
  calls,
  credentialId = null,
  intent = null,
  accountNative = false,
  beforeSend,
  onState,
  deps: given = {},
}) {
  // Kept, because viem wraps what a signer throws, and a wrapped one would read as a sponsorship
  // failure and be sent again self-funded.
  let stopped = null
  // Set once the member has signed the current attempt: from then on it may have reached the bundler.
  let signedOp = false
  // Set when an attempt was signed and nobody said that it was refused. Never cleared: what a later
  // attempt is told says nothing about an earlier one.
  let mayHaveLanded = false
  const deps = {
    ...given,
    beforeSend: () => {
      try {
        beforeSend?.()
      } catch (err) {
        stopped = err
        throw err
      }
      signedOp = true
    },
  }
  // Pin to the SESSION's credential when the caller knows it (spec 045 US3 —
  // multiple passkeys may map to the same address book entry set); fall back
  // to the address match for older callers.
  const book = (deps.knownCredentials ?? knownCredentials)(deps.storage)
  const credential =
    (credentialId && book.find((c) => c.credentialId === credentialId)) ||
    book.find((c) => c.address?.toLowerCase() === address?.toLowerCase())
  if (!credential) {
    throw new Error('No passkey credential is linked to this account on this browser — sign in again.')
  }
  // Refuse incomplete records with an actionable message BEFORE any ceremony
  // (spec 045 FR-006 — previously crashed as "reading 'id'" inside the signer).
  if (!isTransactComplete(credential)) throw new CredentialRecordIncomplete()

  const net = getNetwork(chainId)
  const bundlerUrls = net?.passkey?.bundlerUrls ?? []
  const intentCapable = Boolean(intent?.intentCapable)

  let route
  try {
    route = await chooseRoute({
      intentCapable,
      accountNative,
      probeRelayer: deps.probeRelayer ?? defaultRelayerProbe(chainId),
      probeBundler: deps.probeBundler ?? defaultBundlerProbe(bundlerUrls),
    })
  } catch (error) {
    // Some bundlers block/flake health probes (especially mobile webviews) while
    // still accepting sendUserOperation. If we have a configured bundler rail and
    // no intent path to take, optimistically attempt the UserOp rather than fail
    // before submission.
    if (
      error instanceof SubmissionUnavailable &&
      // Only force the UserOp route when it's the sole viable route:
      // no intent leg, non-account-native action, and a configured bundler.
      !intentCapable &&
      !accountNative &&
      bundlerUrls.length > 0
    ) {
      route = 'userop'
    } else {
      throw error
    }
  }

  onState?.({ state: LIFECYCLE.DRAFT, route })

  if (route === 'intent') {
    // Row 1: the caller supplied the 035 intent leg (ERC-1271 signature +
    // relay client submission) — the ceremony happens inside submitIntent.
    const { intentId, checkIncluded } = await intent.submitIntent()
    onState?.({ state: LIFECYCLE.SUBMITTED, route, intentId })
    return { route, intentId, ...(await trackToInclusion({ checkIncluded, onState })) }
  }

  // Row 2/3: UserOperation. buildAccount wires the WebAuthn owner — the
  // sendUserOperation call below triggers exactly ONE assertion ceremony
  // covering the whole batch (FR-008/FR-016). The credential's real owner
  // slot is resolved from the chain (FR-009) — accounts that added
  // controllers sign with the correct index, not a hardcoded 0.
  const ownerIndex = await (deps.resolveOwnerIndex ?? resolveOwnerIndex)({
    chainId,
    accountAddress: address,
    credential,
    deps,
  })
  const build = deps.buildAccount ?? buildAccount
  // Pass the SESSION address (the FairWins-factory address the user funded) so buildAccount pins the
  // UserOp sender to it — never viem's hardwired Coinbase-factory address, which is empty.
  let acct = await build({ chainId, credential, accountAddress: address, ownerIndex, deps })
  const { calls: shaped } = buildAction(calls)

  // Sponsored attempt with a never-stranded self-funded fallback (spec 050 / FR-007): if a paymaster
  // was wired and sponsorship couldn't be applied (endpoint down/refused, transport error — NOT an
  // on-chain revert of the user's op), rebuild self-funded and retry ONCE. A reverting op is
  // surfaced, never silently re-sent.
  let sponsored = acct.sponsored
  let bundlerClient = acct.bundlerClient
  let hash
  // B-054: a send that errors may still have reached the bundler, so the self-funded retry below
  // must carry the SAME nonce — the EntryPoint then lets only one of the two execute. Left to
  // itself viem picks a fresh nonce key per build, and both would run.
  const nonce = await acct.account?.getNonce?.().catch(() => undefined)
  const send = async () => {
    signedOp = false
    try {
      return await bundlerClient.sendUserOperation({ calls: shaped, ...(nonce === undefined ? {} : { nonce }) })
    } catch (err) {
      if (signedOp && !refusedOutright(err)) mayHaveLanded = true
      throw stopped ?? err
    }
  }
  // The one way out of a failed send: an ordinary error only when nothing can still land.
  const failure = (err) => {
    if (!mayHaveLanded) return err
    const unresolved = unresolvedSend(err)
    onState?.({ state: LIFECYCLE.UNRESOLVED, route, reason: unresolved.message })
    return unresolved
  }
  try {
    hash = await send()
  } catch (err) {
    if (stopped) throw err
    // With no nonce to pin, a second operation could run beside the first.
    const canRetry = nonce !== undefined || !mayHaveLanded
    if (!sponsored || !canRetry || !isSponsorshipUnavailable(err)) throw failure(err)
    onState?.({ state: LIFECYCLE.DRAFT, route, sponsored: false })
    try {
      acct = await build({ chainId, credential, accountAddress: address, ownerIndex, deps: { ...deps, noPaymaster: true } })
      sponsored = false
      bundlerClient = acct.bundlerClient
      hash = await send()
    } catch (retryError) {
      throw failure(retryError)
    }
  }
  onState?.({ state: LIFECYCLE.SUBMITTED, route, userOpHash: hash, sponsored })

  const outcome = await trackToInclusion({
    checkIncluded: async () => {
      const receipt = await bundlerClient.getUserOperationReceipt({ hash }).catch(() => null)
      if (!receipt) return { state: 'pending' }
      return receipt.success
        ? { state: 'included', txHash: receipt.receipt.transactionHash }
        : { state: 'failed', reason: 'user operation reverted' }
    },
    onState,
  })
  return { route, sponsored, userOpHash: hash, ...outcome }
}

function unresolvedSend(cause) {
  const message =
    'This may have gone through. We got no clear answer from the network. Check your activity before you do it again.'
  const error = new Error(message, { cause })
  error.code = OUTCOME_UNRESOLVED
  error.shortMessage = message
  error.userMessage = message
  return error
}
