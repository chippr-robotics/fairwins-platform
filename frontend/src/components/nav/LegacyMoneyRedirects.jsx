import { Navigate, useLocation } from 'react-router-dom'
import { LEGACY_TRANSFER_TAB, WAGERS_PATH, legacyTransferPath, pathKeepingQuery } from '../../config/appNav'

/**
 * Old links to the places Payments replaced (spec 127). Both keep the query and the router state, so
 * a shared four-word code and a wager opened from a notice still arrive. `replace` keeps Back from
 * bouncing off the old address.
 */

/** `/wagers` opens Payments ▸ Wager. */
export function WagersRedirect() {
  const { search, state } = useLocation()
  return <Navigate to={pathKeepingQuery(WAGERS_PATH, search)} replace state={state} />
}

/** Wraps the `/wallet` page: `?tab=paytransfer` leaves before the page mounts. */
export function LegacyTransferRedirect({ children }) {
  const { search, state } = useLocation()
  if (new URLSearchParams(search).get('tab') !== LEGACY_TRANSFER_TAB) return children
  return <Navigate to={legacyTransferPath(search)} replace state={state} />
}
