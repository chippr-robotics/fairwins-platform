import { useCallback, useMemo } from 'react'
import { useTransfer, TRANSFER_KIND } from './useTransfer'
import { useWallet } from './useWalletManagement'
import { useChainTokens } from './useChainTokens'
import { useBitcoinWallet } from './useBitcoinWallet'
import usePortfolio from './usePortfolio'
import { useAccountAssets } from './useAccountAssets'
import { getBitcoinNetwork } from '../config/bitcoinNetworks'
import { NETWORKS, isInCohort } from '../config/networks'
import { getPortfolioRegistry, getPortfolioChainIds } from '../config/assetTaxonomy'
import { formatUnits } from '../lib/evm/units'
import { filterAssetsForActivity, defaultAssetKey } from '../lib/assets/assetActivity'

const toNum = (v) => (v == null || v === '' ? null : Number(v))
// The balance as an exact decimal string. `balance` is a float, for display and sorting only.
const exactFrom = (raw, decimals) => (raw == null ? null : formatUnits(raw, decimals))

/**
 * useSelectableAssets (spec 064) — the shared, activity-scoped, acting-account-aware
 * asset option list behind the Universal Asset Selector. It generalizes the
 * `assetOptions` assembly so Pay, Request, Wager and Trade all list an identical asset set
 * (FR-001, FR-002).
 *
 * Data sources (never new network reads — this is a pure memo over already-fetched
 * state):
 *   - the connected chain's native + stablecoin (always present, even at zero
 *     balance, so a form is usable before balances load);
 *   - native Bitcoin (spec 061) when the passkey BTC wallet is ready AND the acting
 *     account is personal (custody vaults / recovered EOAs are EVM and can't hold BTC);
 *   - every native/erc20 holding of the ACTING source — personal `usePortfolio`, or
 *     `useAccountAssets(actingAddress)` for a vault / recovered legacy account.
 *
 * The list is then filtered by the activity's capability profile (FR-008): Bitcoin
 * and the native coin drop out of `wager` (EVM ERC-20 escrow only), etc.
 *
 * Routing is NOT re-derived here: `isGasless(option)` delegates to the send engine's
 * per-asset quote (Bitcoin forced false — never gasless, FR-005).
 *
 * `catalog` mode (spec 064 follow-up) — for RECEIVING, a member should be able to
 * request ANY platform-supported asset, not just what they currently hold. When
 * `catalog` is true the list is unioned with the full bundled asset registry
 * (`getPortfolioRegistry`) across every configured network (mainnets + the connected
 * chain), so an unheld-but-supported asset appears (balance 0). Held balances are
 * preserved where known. Non-catalog callers (Pay/Wager/Transfer, which SPEND) keep
 * the held-only list. The default selection is unchanged either way (connected
 * stablecoin ⇒ USDC).
 *
 * @param {{ activity: 'pay'|'request'|'wager'|'transfer', actingAddress?: string|null, catalog?: boolean }} params
 * @returns {{ options: object[], defaultKey: string|null, isGasless: (o:object)=>boolean, priceMap?: Map }}
 */
export function useSelectableAssets({ activity, actingAddress = null, catalog = false } = {}) {
  const { chainId } = useWallet()
  const { balanceOf, quoteGaslessForAsset } = useTransfer()
  const tokens = useChainTokens()
  const btc = useBitcoinWallet()
  const portfolio = usePortfolio()
  const actingAssets = useAccountAssets(actingAddress)

  const connectedChainId = Number(tokens.chainId ?? chainId)

  const isConnectedStableAddr = useCallback(
    (addr) => Boolean(addr && tokens.stableAddress && addr.toLowerCase() === tokens.stableAddress.toLowerCase()),
    [tokens.stableAddress],
  )

  // The full (pre-activity-filter) option list.
  const allOptions = useMemo(() => {
    const byKey = new Map()
    const put = (opt) => byKey.set(opt.key, { ...(byKey.get(opt.key) || {}), ...opt })

    if (tokens.native) {
      put({
        key: `${connectedChainId}:native`,
        chainId: connectedChainId,
        kind: 'native',
        address: null,
        symbol: tokens.native,
        name: tokens.nativeName,
        decimals: tokens.nativeDecimals,
        networkName: tokens.networkName,
        balance: actingAddress ? null : toNum(balanceOf(TRANSFER_KIND.NATIVE)),
        exactBalance: actingAddress ? null : balanceOf(TRANSFER_KIND.NATIVE) || null,
      })
    }
    if (tokens.stableAddress) {
      put({
        key: `${connectedChainId}:${tokens.stableAddress.toLowerCase()}`,
        chainId: connectedChainId,
        kind: 'erc20',
        address: tokens.stableAddress,
        symbol: tokens.stable,
        name: tokens.stableName,
        decimals: tokens.stableDecimals,
        networkName: tokens.networkName,
        balance: actingAddress ? null : toNum(balanceOf(TRANSFER_KIND.STABLE)),
        exactBalance: actingAddress ? null : balanceOf(TRANSFER_KIND.STABLE) || null,
      })
    }

    // Native Bitcoin — personal wallet only. Balance is the SPENDABLE amount.
    if (!actingAddress && btc.status === 'ready') {
      put({
        key: 'bitcoin:native',
        chainId: btc.networkId,
        kind: 'btc-native',
        address: null,
        symbol: 'BTC',
        name: 'Bitcoin',
        decimals: 8,
        networkName: getBitcoinNetwork(btc.networkId)?.name || 'Bitcoin',
        balance: (btc.balances?.spendableSats ?? 0) / 1e8,
        exactBalance: exactFrom(btc.balances?.spendableSats ?? 0, 8),
      })
    }

    const source = actingAddress ? actingAssets.holdings : portfolio.holdings
    for (const h of source || []) {
      if (h.asset.kind !== 'native' && h.asset.kind !== 'erc20') continue // no NFTs in a value action
      const keepZero = h.asset.kind === 'native' || isConnectedStableAddr(h.asset.address)
      if (!(h.balance > 0) && !keepZero) continue
      put({
        key: `${Number(h.asset.chainId)}:${String(h.asset.id).toLowerCase()}`,
        chainId: Number(h.asset.chainId),
        kind: h.asset.kind,
        address: h.asset.address || null,
        symbol: h.asset.symbol,
        name: h.asset.name,
        decimals: h.asset.decimals,
        networkName: h.network,
        balance: h.balance,
        exactBalance: exactFrom(h.balanceRaw, h.asset.decimals),
      })
    }

    // Catalog union (receive-any): add every bundled-registry asset across all
    // configured networks so an unheld-but-supported asset can still be requested.
    // A held option already in the map wins (its real balance is preserved); a
    // catalog-only asset lands at balance 0 (honest — you hold none yet).
    if (catalog) {
      // Bounded by the BUILD'S COHORT, like every other roster (#1265, constitution III).
      //
      // `getPortfolioChainIds()` defaults to mainnets only. On a mainnet build that IS the
      // cohort and this list is byte-identical to before. On a TESTNET build it was the
      // exact inversion: the catalog offered assets on the six mainnets the build must not
      // read, and hid every testnet it may — so a testnet member picking a Receive asset,
      // a Supply asset, or a bridge DESTINATION was choosing from the wrong cohort
      // entirely. Asking for the testnets and then filtering by cohort says what is meant;
      // `includeTestnets: true` alone would return both halves.
      const catalogChainIds = new Set(
        getPortfolioChainIds({ includeTestnets: true }).filter((id) => isInCohort(id)),
      )
      if (Number.isFinite(connectedChainId)) catalogChainIds.add(connectedChainId)
      for (const cid of catalogChainIds) {
        const net = NETWORKS[cid]
        if (!net) continue
        for (const entry of getPortfolioRegistry(cid)) {
          if (entry.kind !== 'native' && entry.kind !== 'erc20') continue // no NFTs in a value action
          const key = `${cid}:${entry.kind === 'native' ? 'native' : String(entry.address).toLowerCase()}`
          const existing = byKey.get(key)
          byKey.set(key, {
            key,
            chainId: cid,
            kind: entry.kind,
            address: entry.address || null,
            symbol: entry.symbol,
            name: entry.name,
            decimals: entry.decimals,
            networkName: net.name,
            balance: 0,
            ...(existing || {}), // a held row (real balance) always wins
          })
        }
      }
    }

    return [...byKey.values()].sort((a, b) => {
      const ac = a.chainId === connectedChainId ? 0 : 1
      const bc = b.chainId === connectedChainId ? 0 : 1
      if (ac !== bc) return ac - bc
      const bal = (b.balance ?? 0) - (a.balance ?? 0)
      if (bal !== 0) return bal
      return (a.symbol || '').localeCompare(b.symbol || '') // stable, readable tiebreak
    })
  }, [
    actingAddress, actingAssets.holdings, portfolio.holdings, tokens, connectedChainId,
    balanceOf, isConnectedStableAddr, btc.status, btc.networkId, btc.balances?.spendableSats, catalog,
  ])

  const options = useMemo(() => filterAssetsForActivity(activity, allOptions), [activity, allOptions])

  const defaultKey = useMemo(
    () => defaultAssetKey(activity, options, { connectedChainId, stableAddress: tokens.stableAddress }),
    [activity, options, connectedChainId, tokens.stableAddress],
  )

  // Bitcoin is never gasless (FR-005/FR-015); otherwise defer to the engine's quote.
  const isGasless = useCallback(
    (opt) => (opt?.kind === 'btc-native' ? false : quoteGaslessForAsset(opt)),
    [quoteGaslessForAsset],
  )

  return { options, defaultKey, isGasless, priceMap: portfolio.priceMap }
}

export default useSelectableAssets
