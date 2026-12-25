/**
 * HashPerp reads (spec 124), on the MARKET's chain whatever network the wallet is on. Every read
 * resolves one of three states — read / not-deployed / unreadable — so a failed read has no value
 * that could be rendered as a zero.
 */
import { HASH_PERP_ABI } from '../../abis/HashPerp'
import { HASH_PERP_ACCOUNT_ABI } from '../../abis/HashPerpAccount'
import { HASH_PERP_ACCOUNT_FACTORY_ABI } from '../../abis/HashPerpAccountFactory'
import { getContractAddressForChain, getDeploymentBlockForChain } from '../../config/contracts'
import { readContract } from '../chains/readContract'
import { getPublicClient } from '../chains/publicClient'
import { eventScanHandle } from '../chains/eventScan'
import { scanLogs } from '../chain/logScan'
import { notDeployed, readOk, unreadable } from '../chains/chainReadResult'
import { decodeHashPerpError } from './errors'
import { fetchFeeQuote, FEE_SERVICES } from '../fees/feeQuote'
import { FEE_ROUTER_ABI } from '../../abis/FeeRouter'
import { getReadProvider } from '../../utils/rpcProvider'

export const POSITION_PAGE_SIZE = 50n
export const MAX_POSITION_PAGES = 10
/** Log chunks one refresh may spend finding an account's requests; the scan resumes on the next. */
export const POSITION_LOG_CHUNKS = 40
const ZERO = '0x0000000000000000000000000000000000000000'
const reasonOf = (e) => e?.shortMessage || e?.message || 'could not be read'
const sameAddress = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()

export async function readMarket(chainId) {
  const address = getContractAddressForChain('hashPerp', chainId)
  if (!address) return notDeployed(chainId)
  const read = (functionName) => readContract(chainId, { address, abi: HASH_PERP_ABI, functionName })
  try {
    const [market, params, maxRequestPrice, minSize] = await Promise.all([
      read('getMarket'),
      read('getParams'),
      read('REQUEST_PRICE'),
      read('MIN_SIZE'),
    ])
    return readOk(chainId, { address, market, params, maxRequestPrice, minSize }, null, Date.now())
  } catch (e) {
    return unreadable(chainId, reasonOf(e))
  }
}

/** The wallet balance of `owner`, or null when it could not be read. */
async function readWalletBalance(chainId, owner) {
  try {
    const client = getPublicClient(chainId)
    return client ? await client.getBalance({ address: owner }) : null
  } catch {
    return null
  }
}

/** Why a NEW position would be refused, as far as the factory says. Null when it says nothing. */
async function readOpenBlock(chainId, factory, owner) {
  try {
    await readContract(chainId, {
      address: factory,
      abi: HASH_PERP_ACCOUNT_FACTORY_ABI,
      functionName: 'openTerms',
      args: [owner],
    })
    return null
  } catch (e) {
    const name = decodeHashPerpError(e)?.name
    // Anything else is an unread answer, not a refusal: the contract still enforces its terms.
    return name === 'EnforcedPause' || name === 'SanctionedAddress' ? name : null
  }
}

const ownerOfAccount = (chainId, address) =>
  readContract(chainId, { address, abi: HASH_PERP_ACCOUNT_ABI, functionName: 'owner' })

/**
 * The member's trading account: `account` is null when they have none yet.
 *
 * The factory is how an account is FOUND. It is not needed to USE one: closing, margin and
 * withdrawal are calls to the account itself. Two rules follow.
 *
 *  1. No address is used until the account ITSELF names the member as its owner. That holds for
 *     the factory's answer as much as for a remembered one: an account is an immutable clone, so
 *     its `owner()` is a fact about it, and the factory's `accountOf` is only the factory's word.
 *  2. An account this device has already confirmed (`remembered`) is kept for as long as it names
 *     the member, whatever the factory says later. A factory that cannot be read sets
 *     `factoryUnread`; one that answers with nothing or with another address sets
 *     `factoryDisagrees`. Either way a new position is not offered and every exit is, and the
 *     remembered address is never replaced by the answer that contradicts it.
 */
export async function readTradingAccount(chainId, owner, remembered = null) {
  const factory = getContractAddressForChain('hashPerpAccountFactory', chainId)
  if (!factory) return notDeployed(chainId)
  try {
    let named = null
    let asked = true
    let askError = null
    try {
      const answer = await readContract(chainId, {
        address: factory,
        abi: HASH_PERP_ACCOUNT_FACTORY_ABI,
        functionName: 'accountOf',
        args: [owner],
      })
      named = answer && answer !== ZERO ? answer : null
    } catch (e) {
      asked = false
      askError = e
    }

    let account = null
    let factoryDisagrees = false
    if (remembered && sameAddress(await ownerOfAccount(chainId, remembered), owner)) {
      account = remembered
      factoryDisagrees = asked && !(named && sameAddress(named, remembered))
    }
    if (!account) {
      if (!asked) throw askError
      if (named) {
        if (!sameAddress(await ownerOfAccount(chainId, named), owner)) {
          throw new Error('the factory named a trading account that another address owns')
        }
        account = named
      }
    }

    const termsReadable = asked && !factoryDisagrees
    const [balance, walletBalance, openBlock] = await Promise.all([
      account ? readContract(chainId, { address: account, abi: HASH_PERP_ACCOUNT_ABI, functionName: 'balance' }) : null,
      readWalletBalance(chainId, owner),
      termsReadable ? readOpenBlock(chainId, factory, owner) : null,
    ])
    return readOk(chainId, { factory, account, balance, walletBalance, openBlock, factoryUnread: !asked, factoryDisagrees })
  } catch (e) {
    return unreadable(chainId, reasonOf(e))
  }
}

/** The block every read of one answer is made at. */
async function headBlock(chainId) {
  const client = getPublicClient(chainId)
  if (!client) throw new Error('no endpoint for this network')
  return client.getBlockNumber()
}

/**
 * One position as the market reports it at `blockNumber`, or null when there is none with that
 * number or `account` does not hold it. HashPerp's `getPosition` gives the position's place in
 * the market's list, which is where its figures (equity, notional, maintenance) are read from.
 */
async function readPositionById(chainId, address, account, id, blockNumber) {
  const at = (functionName, args) => readContract(chainId, { address, abi: HASH_PERP_ABI, functionName, args, blockNumber })
  let position
  try {
    position = await at('getPosition', [id])
  } catch (e) {
    if (decodeHashPerpError(e)?.name === 'UnknownPosition') return null
    throw e
  }
  if (!sameAddress(position.owner, account)) return null
  const [view] = await at('getPositions', [BigInt(position.listIndex), 1n])
  if (!view || view.id !== id) throw new Error('the position list did not match the position at one block')
  return view
}

/**
 * The position numbers `account` has ever requested, from the account's OWN log — or null when
 * that log could not be read whole up to `blockNumber`. An account's log is the one index of its
 * positions that does not depend on how many positions the market holds.
 */
async function readRequestedIds(chainId, account, blockNumber) {
  // Never from block 0: an unrecorded bound is a scan of the whole chain.
  const fromBlock =
    getDeploymentBlockForChain('hashPerpAccountFactory', chainId) || getDeploymentBlockForChain('hashPerp', chainId)
  if (!fromBlock) return null
  try {
    const handle = eventScanHandle(chainId, { address: account, abi: HASH_PERP_ACCOUNT_ABI })
    if (!handle) return null
    const { logs, complete, scannedTo } = await scanLogs({
      contract: handle,
      filters: [handle.filters.OpenRequested()],
      fromBlock,
      chainId,
      maxChunks: POSITION_LOG_CHUNKS,
    })
    // A scan that stops short of the block the positions are read at can be missing a request.
    if (!complete || BigInt(scannedTo) < blockNumber) return null
    return logs.map((log) => BigInt(log.args.id))
  } catch {
    return null
  }
}

/**
 * The positions `account` holds.
 *
 * HashPerp has no per-owner index, so the market's list is paged through, bounded. Every page is
 * read at ONE block: the market moves its last entry into the slot a close frees, so pages read
 * at different blocks can miss a position or return it twice.
 *
 * Past the bound, the account's own log says which positions it requested and each is read by
 * number. Only when that log cannot be read whole is the list marked partial — and then a
 * position is still reachable by its number (`lookupPosition`).
 */
export async function readPositions(chainId, account) {
  const address = getContractAddressForChain('hashPerp', chainId)
  if (!address) return notDeployed(chainId)
  try {
    const blockNumber = await headBlock(chainId)
    const at = (functionName, args) => readContract(chainId, { address, abi: HASH_PERP_ABI, functionName, args, blockNumber })
    const total = await at('positionCount')
    const byId = new Map()
    let offset = 0n
    for (let page = 0; page < MAX_POSITION_PAGES && offset < total; page += 1) {
      const items = await at('getPositions', [offset, POSITION_PAGE_SIZE])
      for (const view of items) if (sameAddress(view.position.owner, account)) byId.set(view.id, view)
      offset += POSITION_PAGE_SIZE
    }
    let partial = offset < total
    if (partial) {
      const ids = await readRequestedIds(chainId, account, blockNumber)
      if (ids) {
        for (const id of ids) {
          if (byId.has(id)) continue
          const view = await readPositionById(chainId, address, account, id, blockNumber)
          if (view) byId.set(id, view)
        }
        partial = false
      }
    }
    const rows = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    return readOk(chainId, { rows, total, partial, searched: offset < total ? offset : total, blockNumber })
  } catch (e) {
    return unreadable(chainId, reasonOf(e))
  }
}

/**
 * One position by its number, for a list that is partial. `row` is null when the market has no
 * such position or `account` does not hold it — which is an answer, not a failed read.
 */
export async function lookupPosition(chainId, account, id) {
  const address = getContractAddressForChain('hashPerp', chainId)
  if (!address) return notDeployed(chainId)
  try {
    const blockNumber = await headBlock(chainId)
    return readOk(chainId, { row: await readPositionById(chainId, address, account, id, blockNumber) })
  } catch (e) {
    return unreadable(chainId, reasonOf(e))
  }
}

const NO_FEE = Object.freeze({ available: false, bps: 0, capBps: 0, routerAddress: null })

/**
 * The rate a request to open will be charged, asked of the FeeRouter the FACTORY holds — the one
 * the member's account will read — not of this build's configured router. The two can differ
 * (a router repointed before the config ships), and in that window the configured address would
 * answer for a contract that is not the one charging.
 *
 * No factory ⇒ nothing can be opened, so there is no fee to quote. A rate with no treasury set is
 * not charged by the account, so it is quoted as no fee. Anything unread is `{ failed: true }`:
 * an unread rate is not a zero one, and opening is blocked on it.
 */
export async function readOpenFeeQuote(chainId) {
  const factory = getContractAddressForChain('hashPerpAccountFactory', chainId)
  if (!factory) return NO_FEE
  try {
    const routerAddress = await readContract(chainId, {
      address: factory,
      abi: HASH_PERP_ACCOUNT_FACTORY_ABI,
      functionName: 'feeRouter',
    })
    const quote = await fetchFeeQuote({
      serviceId: FEE_SERVICES.HASHPERP_OPEN,
      chainId,
      provider: getReadProvider(chainId),
      routerAddress,
    })
    if (!quote.available || !(quote.bps > 0)) return quote
    const treasury = await readContract(chainId, { address: routerAddress, abi: FEE_ROUTER_ABI, functionName: 'treasury' })
    return !treasury || treasury === ZERO ? { ...quote, bps: 0, waivedNoTreasury: true } : { ...quote, treasury }
  } catch {
    return { failed: true, available: false, bps: 0 }
  }
}
