/**
 * Whether an encryption key may open a Bitcoin wallet in THIS build. The one place copy asks that:
 * `offeredKeyUses()` answers with it. It is its own file because `native/runtime.js` needs it too and
 * cannot load the navigation and the backup registry that `keyUses.js` reads.
 *
 * An OR on purpose. The wallet does not read the tenant's `bitcoin` feature: `useBitcoinWallet` offers
 * it wherever a Bitcoin gateway is configured. Naming a wallet that is not there does no harm. Leaving
 * out one that works hides who can take the coins in it, so either sign of it is enough.
 */
import { isFeatureEnabled } from '../../config/tenant'
import { bitcoinGatewayUrl } from '../bitcoin/gatewayClient'

export const opensBitcoin = () => isFeatureEnabled('bitcoin') || bitcoinGatewayUrl() !== ''
