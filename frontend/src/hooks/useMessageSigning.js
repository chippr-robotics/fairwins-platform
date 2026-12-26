/**
 * Protect ▸ Verify — signing and verification state for the current identity.
 *
 * Wiring only: every decision lives in `lib/verify/` so it is testable without React, and the
 * hook's job is to bind the identity (spec 043 operate-as, spec 041 login method, spec 062
 * recovered legacy keys) to those functions and hold the result.
 *
 * The signing capability is resolved EAGERLY (not on click) so the surface can disclose up
 * front what this account can and cannot do — a vault has no signing key, and finding that out
 * only after a member has typed their message is a worse experience than being told first.
 */

import { useCallback, useContext, useMemo, useRef, useState } from 'react'
import { useWallet } from './useWalletManagement'
import { CustodyContext } from '../contexts/CustodyContext'
import { readSession } from '../connectors/passkey'
import { resolveMessageSigner, signMessageAsAccount, SignatureDeclined } from '../lib/verify/signMessage'
import { verifyMessage, verifyOnChain, VERIFY_STATUS } from '../lib/verify/verifyMessage'

const PERSONAL = { mode: 'personal' }

export function useMessageSigning({ deps = {} } = {}) {
  const { address, chainId, loginMethod, signer } = useWallet()
  // Read the context directly and degrade to personal mode when no CustodyProvider is mounted,
  // matching useActiveAccount — this surface renders inside Protect, but its forms are also
  // mounted bare in tests.
  const custody = useContext(CustodyContext)
  const identity = custody?.active ?? PERSONAL
  const legacySigner = custody?.legacySigner ?? null
  const hardwareSigner = custody?.hardwareSigner ?? null
  const requestActingSigner = custody?.requestActingSigner ?? null

  const [signing, setSigning] = useState(false)
  const [document, setDocument] = useState(null)
  const [signError, setSignError] = useState(null)

  const [verifying, setVerifying] = useState(false)
  const [verdict, setVerdict] = useState(null)
  // Editing any field retires the verdict AND any check still in flight: an answer about the old
  // text must not land beside the new text.
  const checkRun = useRef(0)

  // Acting as a recovered legacy account (spec 062) signs with THAT key, so the proof is
  // attributed to the recovered address the member is presenting — not to the wallet that
  // happens to be connected underneath it.
  const isActingSignerMode = identity.mode === 'legacy' || identity.mode === 'hardware'
  const activeSigner = identity.mode === 'legacy' ? legacySigner : identity.mode === 'hardware' ? hardwareSigner : signer
  const activeAddress = isActingSignerMode ? identity.address ?? address : address

  const resolved = useMemo(() => {
    const credentialId = loginMethod === 'passkey' ? (deps.readSession ?? readSession)()?.credentialId : undefined
    return (deps.resolveMessageSigner ?? resolveMessageSigner)({
      loginMethod: isActingSignerMode ? 'legacy' : loginMethod,
      signer: activeSigner,
      address: activeAddress,
      chainId,
      identity,
      passkey: credentialId ? { credentialId } : null,
    })
    // `deps` is a pinned test seam, not a reactive input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginMethod, activeSigner, activeAddress, chainId, identity])

  // Spec 088 — an acting identity with no in-memory signer can still sign: the deferred
  // ceremony (unlock / device connect) runs at sign time via the global SignerRequestHost, so
  // the capability is honest about being ABLE to sign, and sign() acquires the signer.
  const capability = useMemo(() => {
    if (isActingSignerMode && !activeSigner) {
      return { canSign: true, kind: identity.mode, scheme: 'eip191' }
    }
    return resolved
  }, [isActingSignerMode, activeSigner, identity.mode, resolved])

  const sign = useCallback(
    async (message) => {
      setSignError(null)
      setSigning(true)
      try {
        // Spec 088 — acquire the acting signer on demand: the global ceremony host renders the
        // unlock / device dialog now, and a cancel surfaces as the cancelled-signing message.
        let resolvedForSign = capability
        if (isActingSignerMode && !activeSigner && requestActingSigner) {
          const acting = await requestActingSigner()
          resolvedForSign = (deps.resolveMessageSigner ?? resolveMessageSigner)({
            loginMethod: 'legacy',
            signer: acting,
            address: activeAddress,
            chainId,
            identity,
            passkey: null,
          })
        }
        const doc = await (deps.signMessageAsAccount ?? signMessageAsAccount)({
          message,
          resolved: resolvedForSign,
          chainId,
        })
        setDocument(doc)
        return doc
      } catch (error) {
        setDocument(null)
        setSignError(
          error instanceof SignatureDeclined
            ? 'Signing was cancelled — nothing was signed.'
            : error?.shortMessage || error?.message || 'The message could not be signed.',
        )
        return null
      } finally {
        setSigning(false)
      }
    },
    [capability, chainId, deps, isActingSignerMode, activeSigner, requestActingSigner, activeAddress, identity],
  )

  const clearSigned = useCallback(() => {
    setDocument(null)
    setSignError(null)
  }, [])

  /**
   * Verify a claim. **This never rejects**, and that is a contract, not a convenience.
   *
   * It used to be `try/finally` with no `catch`, so a throw anywhere beneath it — an input shape
   * nobody anticipated, a provider that raises instead of resolving — escaped as a rejected
   * promise. The form does not await it either, so the result was: `verifying` resets, no verdict
   * renders, no error renders. The member presses Check and NOTHING HAPPENS. Silence is the one
   * outcome this surface must never produce, and one review (#1163) surfaced two separate inputs
   * that reached it; patching those two inputs would have left the next one to be found the same
   * way.
   *
   * So a throw becomes the honest third state instead. "We could not complete the check" is
   * literally true of an internal failure, and `unverifiable` is precisely the state that says so
   * without claiming anything about the signature.
   *
   * This is the OFFLINE check: `verifyMessage` cannot reach a network. It stays async and guarded
   * anyway, because it can still be handed something unexpected, and the never-reject contract is
   * what the surface depends on.
   */
  const verify = useCallback(
    async (claim) => {
      const run = ++checkRun.current
      setVerifying(true)
      try {
        const result = await (deps.verifyMessage ?? verifyMessage)(claim)
        if (run === checkRun.current) setVerdict(result)
        return result
      } catch (error) {
        console.error('Signature check failed unexpectedly:', error)
        const result = {
          status: VERIFY_STATUS.UNVERIFIABLE,
          method: null,
          signer: null,
          reason: 'Something went wrong while checking this signature, so nothing could be established about it. Try again.',
        }
        if (run === checkRun.current) setVerdict(result)
        return result
      } finally {
        setVerifying(false)
      }
    },
    [deps],
  )

  /**
   * The explicit escalation, for what the offline check cannot know: ask about the claimed account, on
   * a network the member names. Same never-reject contract as `verify`.
   */
  const checkOnChain = useCallback(
    async (claim) => {
      const run = ++checkRun.current
      setVerifying(true)
      try {
        const result = await (deps.verifyOnChain ?? verifyOnChain)(claim)
        if (run === checkRun.current) setVerdict(result)
        return result
      } catch (error) {
        console.error('On-chain signature check failed unexpectedly:', error)
        const result = {
          status: VERIFY_STATUS.UNVERIFIABLE,
          method: null,
          signer: null,
          canCheckOnChain: true,
          reason: 'Something went wrong while asking that account, so nothing could be established. Try again.',
        }
        if (run === checkRun.current) setVerdict(result)
        return result
      } finally {
        setVerifying(false)
      }
    },
    [deps],
  )

  const clearVerdict = useCallback(() => {
    checkRun.current += 1
    setVerdict(null)
  }, [])

  return {
    address: activeAddress,
    chainId,
    identity,
    capability,
    signing,
    document,
    signError,
    sign,
    clearSigned,
    verifying,
    verdict,
    verify,
    checkOnChain,
    clearVerdict,
  }
}

export default useMessageSigning
