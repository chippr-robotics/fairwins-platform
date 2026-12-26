/**
 * HashPerp (spec 124) — where the market lives, and how its address is derived.
 *
 * The market is one immutable contract deployed through the canonical CREATE2 deployer, so its
 * address is a function of its init code (bytecode plus constructor parameters) and a salt. The
 * record below is what derives it. Only `getContractAddressForChain` is used to read or write:
 * a PREDICTED address is not a deployment, and `predictHashPerpAddress` is for docs, ops and the
 * test that ties the configured address to these inputs.
 */
import { getContractAddress } from 'viem'
import { NETWORKS, cohortChainIds } from './networks'
import { getContractAddressForChain } from './contracts'

export const HASH_PERP_CREATE2 = Object.freeze({
  factory: '0x4e59b44847b379578588920cA78FbF26c0B4956C',
  salt: '0x468f7369dac1297b6628c9283b529814915f80109f989de30691fc7c2529c62d',
  initCodeHash: Object.freeze({
    63: '0x873aa1aa53cca5a3045ae5f03646df95630d780080f5e0a23a9380f6a405883b',
    // The ETC parameter set is a draft; nothing is deployed at the address it predicts.
    61: '0x5c3b855369ff7269c3d68ce091a9019d67b5ad66a4092c5a94030a7da795899f',
  }),
})

/** Mean block time, for turning a number of blocks into an approximate duration. */
export const HASH_PERP_BLOCK_TIME_MS = 13_000n

/** The CREATE2 address of the market's parameter set on a chain, or null when none is recorded. */
export function predictHashPerpAddress(chainId) {
  const initCodeHash = HASH_PERP_CREATE2.initCodeHash[Number(chainId)]
  if (!initCodeHash) return null
  return getContractAddress({
    opcode: 'CREATE2',
    from: HASH_PERP_CREATE2.factory,
    salt: HASH_PERP_CREATE2.salt,
    bytecodeHash: initCodeHash,
  })
}

/** Chains of this build's cohort that have the market deployed. Never crosses testnet/mainnet. */
export function hashPerpChainIds() {
  return cohortChainIds().filter((id) => NETWORKS[id] && Boolean(getContractAddressForChain('hashPerp', id)))
}

/** The one chain this build shows the market on, or null when the cohort has none. */
export function hashPerpChainId() {
  return hashPerpChainIds()[0] ?? null
}

export function hashPerpAvailable() {
  return hashPerpChainId() != null
}

/**
 * The chain the Hashprice view shows for a session whose wallet is on `activeChainId`.
 *
 * The member's own network comes first: where the market is recorded on a network the app lets
 * them select (Network tab) and they are on it, that is the market they see, in any build. This
 * is one chain's data on that chain's own screen, named as that chain, so it is not a read across
 * the testnet/mainnet boundary: nothing here is added to a total, and no mainnet figure and
 * testnet figure share a surface. The build's own cohort is the answer everywhere else, so a
 * member on a network without the market is never shown another cohort's market unasked.
 */
export function hashPerpChainIdFor(activeChainId) {
  const active = Number(activeChainId)
  const network = Number.isInteger(active) ? NETWORKS[active] : null
  if (network?.selectable && getContractAddressForChain('hashPerp', active)) return active
  return hashPerpChainId()
}

export function hashPerpAvailableFor(activeChainId) {
  return hashPerpChainIdFor(activeChainId) != null
}
