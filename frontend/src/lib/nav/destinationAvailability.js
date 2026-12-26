/**
 * Whether a search destination's surface exists in this session.
 *
 * The drawer filters nav ITEMS for the tenant and the active chain before it consults the search
 * index, so an entry cannot resurrect a hidden item. A destination INSIDE a surviving item can still
 * be hidden: Trade always exists, but its Perps and Hashprice tabs do not. Each condition below is
 * the same predicate the tab itself uses, so a search result and the tab cannot disagree. A
 * destination with no condition here exists whenever its item does.
 */
import { isFeatureEnabled } from '../../config/tenant'
import { hashPerpAvailableFor } from '../../config/hashPerp'
import { perpsGatewayUrl } from '../../config/perps'

const CONDITIONS = Object.freeze({
  'trade-perps': () => perpsGatewayUrl() !== '',
  'trade-hashprice': ({ chainId }) => isFeatureEnabled('hashperp') && hashPerpAvailableFor(chainId),
})

/** Ids that carry a condition, for the test that ties each to a real destination. */
export const CONDITIONAL_DESTINATION_IDS = Object.freeze(Object.keys(CONDITIONS))

/**
 * @param {{id: string}} destination
 * @param {{chainId?: number|null}} [session]  the network the wallet is on, if any
 */
export function destinationAvailable(destination, session = {}) {
  const condition = CONDITIONS[destination?.id]
  return condition ? Boolean(condition(session)) : true
}
