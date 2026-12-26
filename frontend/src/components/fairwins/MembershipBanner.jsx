import { useState } from 'react'
import { useWallet, useWalletRoles } from '../../hooks'
import { useModal } from '../../hooks/useUI'
import { useRoleDetails } from '../../hooks/useRoleDetails'
import PremiumPurchaseModal from '../ui/PremiumPurchaseModal'
import './MembershipBanner.css'

/**
 * Offers a membership above the wager form.
 *
 * It judges the ACTING account's membership, through `useRoleDetails`: `hasRole` reads the connected
 * wallet only. Only a DEFINITE absence offers one. A membership that could not be read is unknown,
 * and offering it to a paid-up member leads to a purchase that reverts after their approval lands.
 */
export default function MembershipBanner() {
  const { isConnected } = useWallet()
  const { blockchainSynced } = useWalletRoles()
  const { getRoleDetails } = useRoleDetails()
  const { showModal, hideModal } = useModal()
  const [dismissed, setDismissed] = useState(false)

  const details = getRoleDetails('WAGER_PARTICIPANT')
  const needsMembership = Boolean(details) && details.readable !== false && !details.isActive
  if (!isConnected || !blockchainSynced || dismissed || !needsMembership) return null

  return (
    <div className="dashboard-cta-banner">
      <div className="cta-banner-content">
        <strong>Wagers need a membership</strong>
        <p>Get one to create and accept wagers. Open challenges need Silver or above.</p>
      </div>
      <div className="cta-banner-actions">
        <button
          type="button"
          className="cta-banner-btn"
          onClick={() => showModal(<PremiumPurchaseModal onClose={hideModal} />, { title: '', size: 'large', closable: false })}
        >
          Get Membership
        </button>
        <button type="button" className="cta-banner-dismiss" onClick={() => setDismissed(true)} aria-label="Dismiss">&times;</button>
      </div>
    </div>
  )
}
