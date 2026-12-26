/**
 * The write rail for the Hashprice view (spec 124), modelled on useWrapNative:
 *
 *   a signer       → switch-then-settle to the market's chain, then an explicit gas limit
 *   no signer      → the passkey rail, `sendCalls(..., { chainId })`, only where the chain has one
 *                    (decided by lib/chains/writeRail, signer first)
 *   vault          → a proposal (the trading account belongs to the vault address)
 *   recovered / hardware → signed by that account's signer, on the market's chain only
 *
 * A rail that cannot run is stated before the tap (`writeRail.kind === 'unavailable'`). A call
 * that would revert is simulated and refused before any confirmation. Nothing is reported as done
 * before the chain says so.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWallet } from './useWalletManagement'
import { useActiveAccount } from './useActiveAccount'
import { NETWORKS } from '../config/networks'
import { RAILS, resolveWriteRail } from '../lib/chains/writeRail'
import { settleWalletOn } from '../lib/chains/submitOn'
import { getPublicClient } from '../lib/chains/publicClient'
import { withEstimate } from '../lib/hashperp/calls'
import { describeHashPerpError, isRevert } from '../lib/hashperp/errors'
import { isIncompleteOutcome } from '../lib/chains/receiptOutcome'

const chainName = (id) => NETWORKS[Number(id)]?.name || `chain ${id}`

export function useHashPerpTrade(chainId) {
  const { address, chainId: walletChainId, signer, loginMethod, sendCalls, switchNetwork } = useWallet()
  const { identity, isVault, isLegacy, isHardware, submit: submitAsActive } = useActiveAccount()
  const target = Number(chainId)
  const symbol = NETWORKS[target]?.nativeCurrency?.symbol || ''
  const [busy, setBusy] = useState(false)

  /** Whoever is ACTING: the trading account belongs to this address. */
  const owner =
    (isVault && identity?.vaultAddress) || ((isLegacy || isHardware) && identity?.address) || address || null

  const latestRef = useRef({})
  useEffect(() => {
    latestRef.current = { chainId: walletChainId, signer }
  }, [walletChainId, signer])

  const writeRail = useMemo(() => {
    const unavailable = (reason) => ({ kind: 'unavailable', reason })
    const name = chainName(target)
    if (!owner) return unavailable('Connect a wallet to trade.')
    if (isVault) {
      // A proposal is signed by an owner's wallet. A passkey session has no signer, and offering
      // the rail anyway fails after the tap with nothing sent.
      if (!signer) return unavailable(`Proposing for this vault on ${name} needs a wallet that can sign there. Connect one to trade.`)
      return Number(identity?.chainId) === target
        ? { kind: 'vault' }
        : unavailable(`This vault is being operated on ${chainName(identity?.chainId)}. Operate it on ${name} to trade here.`)
    }
    if (isLegacy || isHardware) {
      return Number(walletChainId) === target
        ? { kind: 'acting-account' }
        : unavailable(`Switch your wallet to ${name} to trade from this account.`)
    }
    // The rail is a property of the SIGNER, not of how the member logged in (lib/chains/writeRail):
    // a signer in hand is used on every chain, and the passkey rail is the fallback only where a
    // bundler exists. Ethereum Classic and Mordor have none, and the seam's reason says so.
    const rail = resolveWriteRail({ chainId: target, signer, loginMethod, chainName: name })
    if (!rail.available) return unavailable(rail.reason)
    if (rail.rail === RAILS.PASSKEY) return { kind: 'passkey' }
    return { kind: Number(walletChainId) === target ? 'signer-same-chain' : 'signer-switch' }
  }, [owner, target, isVault, isLegacy, isHardware, loginMethod, identity?.chainId, walletChainId, signer])

  /** A revert is refused here with its reason; an estimate that could not be made is not. */
  const prepare = useCallback(
    async (call) => {
      try {
        const client = getPublicClient(target)
        const estimate = await client.estimateGas({ account: owner, to: call.to, data: call.data, value: call.value })
        return withEstimate(call, estimate)
      } catch (err) {
        if (isRevert(err)) throw new Error(describeHashPerpError(err, symbol), { cause: err })
        return call
      }
    },
    [target, owner, symbol],
  )

  /**
   * `logs` are the mined transaction's, where the rail returns them (a signer's receipt).
   * @returns {Promise<{status: 'mined'|'submitted'|'proposed', txHash: string|null, logs?: object[]}>}
   */
  const execute = useCallback(
    async (call) => {
      if (writeRail.kind === 'unavailable') throw new Error(writeRail.reason)
      setBusy(true)
      let sent = null
      try {
        const ready = await prepare(call)
        const request = { to: ready.to, value: ready.value, data: ready.data }

        if (writeRail.kind === 'vault') {
          await submitAsActive(request)
          return { status: 'proposed', txHash: null }
        }
        if (writeRail.kind === 'acting-account') {
          const res = await submitAsActive({ ...request, chainId: target, gas: ready.gas })
          return { status: 'submitted', txHash: res?.txHash ?? null }
        }
        if (writeRail.kind === 'passkey') {
          const res = await sendCalls([{ target: ready.to, data: ready.data, value: ready.value }], { chainId: target })
          if (res?.state === 'failed') throw new Error(res.reason || 'The transaction reverted on-chain.')
          if (res?.state && res.state !== 'included') return { status: 'submitted', txHash: null }
          return { status: 'mined', txHash: res?.txHash ?? null }
        }
        // Always through the settle seam: it also checks the signer is really on the market's chain.
        const settled = await settleWalletOn(target, {
          readWallet: () => latestRef.current,
          switchNetwork,
          chainName,
          needsSigner: true,
          subject: 'This transaction',
        })
        sent = await settled.signer.sendTransaction({ ...request, gasLimit: ready.gas })
        const receipt = await sent.wait()
        return { status: 'mined', txHash: receipt?.hash ?? sent.hash, logs: receipt?.logs ?? [] }
      } catch (err) {
        // Spec 126 — thrown as it is: neither "reverted, only the fee was spent" nor "submitted".
        if (isIncompleteOutcome(err)) throw err
        if (sent) {
          if (err?.code === 'CALL_EXCEPTION') {
            throw new Error('The transaction was mined and reverted. Only the network fee was spent.', { cause: err })
          }
          // Broadcast, but the confirmation could not be read: not a failure.
          return { status: 'submitted', txHash: sent.hash }
        }
        throw new Error(describeHashPerpError(err, symbol), { cause: err })
      } finally {
        setBusy(false)
      }
    },
    [writeRail, prepare, submitAsActive, target, sendCalls, switchNetwork, symbol],
  )

  return { owner, writeRail, execute, busy, isVault }
}
