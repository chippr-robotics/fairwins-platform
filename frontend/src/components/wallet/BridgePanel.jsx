import { useState } from 'react'
import BridgeView from './BridgeView'
import BridgeStatusList from './BridgeStatusList'
import BridgeUnavailableNotice from './BridgeUnavailableNotice'
import { BRIDGE_UNAVAILABLE_REASON } from '../../hooks/useBridgeAvailability'
import { bridgeGatewayUrl } from '../../lib/bridge/acrossQuotes'
import './PayTransfer.css'

/**
 * Trade ▸ Bridge (spec 067, US1).
 *
 * It does not gate on the wallet's active chain: a bridge starts on the SOURCE asset's network, and
 * FR-059/FR-061 exist so a member never switches networks to find an asset. The one global
 * precondition is the quoting gateway, because a bridge price cannot be derived client-side.
 * Everything else belongs to the selected source, and BridgeView explains it there (FR-051/FR-052).
 *
 * The in-progress list renders in every case: a paused route or an unreachable gateway must never
 * hide a transfer that is already moving (FR-053).
 */
export default function BridgePanel() {
  const gatewayReady = bridgeGatewayUrl() !== ''
  // Bumped when a bridge is recorded, so the list below reloads at once.
  const [recordedAt, setRecordedAt] = useState(0)

  return (
    <div className="bridge-tab">
      {gatewayReady ? (
        <BridgeView onRecorded={() => setRecordedAt(Date.now())} />
      ) : (
        <BridgeUnavailableNotice reason={BRIDGE_UNAVAILABLE_REASON.GATEWAY} />
      )}
      <BridgeStatusList refreshKey={recordedAt} />
    </div>
  )
}
