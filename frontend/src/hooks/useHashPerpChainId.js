import { useWalletChainId } from './useWalletChainId'
import { hashPerpChainIdFor } from '../config/hashPerp'

/**
 * The chain the Hashprice view shows in this session, or null when there is none (spec 124).
 *
 * One answer for the Trade tab, the view and the drawer's search, so the three cannot disagree
 * about whether the surface exists. It follows the wallet's network first, then the build's cohort
 * (`hashPerpChainIdFor`).
 */
export function useHashPerpChainId() {
  return hashPerpChainIdFor(useWalletChainId())
}
