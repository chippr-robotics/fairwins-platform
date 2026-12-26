/**
 * The member sending, or cancelling, an unanswered request themselves (B-054). Account, signer and
 * network are read at the moment of sending: a cancel from another account burns that account's
 * nonce and leaves the request alive.
 */
import { useCallback, useEffect, useRef } from 'react'
import { useWeb3 } from '../../hooks/useWeb3'
import { NETWORKS } from '../../config/networks'
import { settleWalletOn } from '../chains/submitOn'
import { assertCompleteOutcome } from '../chains/receiptOutcome'
import { getPublicClient } from '../chains/publicClient'
import { signerOf } from './sentIntent'

const chainName = (id) => NETWORKS[Number(id)]?.name || `Chain ${Number(id)}`

/**
 * @param {object} [options]
 * @param {object|Function} [options.signer] - the acting signer, as `useGaslessWrite` takes it
 * @returns {undefined | ((tx: object, intent: object) => Promise<object>)} undefined for a session
 *   with no transaction signer
 */
export function useIntentSender({ signer: signerOverride } = {}) {
  const { signer, account, chainId, switchNetwork } = useWeb3()
  const latestRef = useRef({})
  useEffect(() => {
    latestRef.current = { chainId, signer, account }
  })

  const send = useCallback(
    async (tx, intent) => {
      const target = Number(intent.chainId)
      const actor = String(signerOf(intent)).toLowerCase()
      const otherAccount = () =>
        new Error(`This request was signed by ${signerOf(intent)}. Switch back to that account, then try again.`)
      const settled = await settleWalletOn(target, {
        readWallet: () => latestRef.current,
        switchNetwork,
        chainName,
        needsSigner: true,
        subject: 'This transaction',
      })
      const override = typeof signerOverride === 'function' ? signerOverride() : signerOverride
      const sender = override ?? settled.signer
      if (!sender) throw new Error('No wallet is available to send this from.')
      const connected = latestRef.current.account
      if (sender === latestRef.current.signer && connected && String(connected).toLowerCase() !== actor) throw otherAccount()
      if (String(await sender.getAddress()).toLowerCase() !== actor) throw otherAccount()
      const network = await sender.provider?.getNetwork?.()
      if (network && Number(network.chainId) !== target) {
        throw new Error(`Your wallet is not on ${chainName(target)}. Switch to it, then try again.`)
      }
      const receipt = await (await sender.sendTransaction(tx)).wait()
      await assertCompleteOutcome(receipt, () => getPublicClient(target))
      if (!receipt || receipt.status === 0 || receipt.status === 'reverted') throw new Error('The transaction reverted.')
      return receipt
    },
    [signerOverride, switchNetwork]
  )

  return signer || signerOverride !== undefined ? send : undefined
}
