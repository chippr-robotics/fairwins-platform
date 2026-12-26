/**
 * Does this passkey account already have a master seed somewhere else? (B-038)
 *
 * The seed is random and its wrapped copy lives in ONE browser. "No copy here" therefore says
 * nothing about whether a seed exists: a member who signs in on a new phone, or cleared this
 * browser's data, looks exactly like a first use. Minting a seed for them gives them a different
 * Bitcoin wallet, a backup key that cannot open their backup, and keys that cannot read their
 * private terms, with nothing said.
 *
 * So the question is asked before a seed is made, and the answer has the estate's usual shape:
 * positive evidence is conclusive, a failed read is `unverified` and never "none", and "none"
 * is still not proof (a member who only used Bitcoin leaves no public trace), so it permits the
 * app to ASK the member, never to decide for them.
 */
import { KEY_REGISTRY_ABI } from '../../abis/KeyRegistry'
import { cohortChainIds } from '../../config/networks'
import { getContractAddressForChain, isLocalOnlyChain } from '../../config/contracts'
import { isBackupAvailable, readPointer } from '../backup/backupRegistry'
import { ledgerStore } from '../bitcoin/wallet'
import { BITCOIN_NETWORKS } from '../../config/bitcoinNetworks'
import { readContract } from '../chains/readContract'
import { heldSeedStore } from './prfKeys'
import { hasVault } from '../openChallenge/codeVault'

/** Bound on the whole check. Expiry is `unverified`: the membership purchase waits on this. */
export const EVIDENCE_DEADLINE_MS = 10_000

export const SEED_STATES = Object.freeze({
  EXISTS_ELSEWHERE: 'exists-elsewhere',
  UNVERIFIED: 'unverified',
  /** Something saved in THIS browser is damaged. Unlike `unverified`, waiting does not fix it. */
  RECORDS_UNREADABLE: 'records-unreadable',
  NOT_FOUND: 'not-found',
})

/** Traces in this browser that something was already derived from a seed for this account. */
function hasLocalTrace(account, deps) {
  if ((deps.hasVault ?? hasVault)(account)) return true
  const ledger = deps.bitcoinLedger ?? ledgerStore()
  if (Object.keys(BITCOIN_NETWORKS).some((id) => ledger.hasTrace(account, id))) return true
  return (deps.heldSeeds ?? heldSeedStore()).any(account)
}

/** The shipped chains with a key registry. One only a developer's machine can reach is not a source. */
export function keyRegistryChains() {
  return cohortChainIds()
    .filter((id) => !isLocalOnlyChain(id))
    .map((id) => ({ id, address: getContractAddressForChain('keyRegistry', id) }))
    .filter(({ address }) => Boolean(address))
}

/** The account's published X25519 key as hex, `0x` for none. Rejects when it cannot be read. */
export async function readRegisteredKey(account, id, address) {
  const key = await readContract(id, { address, abi: KEY_REGISTRY_ABI, functionName: 'getPublicKey', args: [account] })
  if (typeof key !== 'string') throw new Error('unreadable key registry answer')
  return key
}

/** One entry per place a seed leaves a public trace. Each resolves true/false or rejects. */
function remoteSources(account, deps) {
  if (deps.sources) return deps.sources
  const sources = keyRegistryChains().map(
    ({ id, address }) => async () => (await readRegisteredKey(account, id, address)).length > 2
  )
  // `readPointer` answers '' for "not configured" as well as for "none", so ask that first.
  if (isBackupAvailable()) {
    sources.push(async () => {
      const cid = await readPointer(account)
      if (cid === null) throw new Error('backup pointer unreadable')
      return Boolean(cid)
    })
  }
  return sources
}

/**
 * @param {string} account passkey account address
 * @param {object} [deps] { sources, hasVault, bitcoinLedger, heldSeeds, deadlineMs } for tests
 * @returns {Promise<'exists-elsewhere'|'unverified'|'records-unreadable'|'not-found'>} never rejects
 */
export async function findSeedEvidence(account, deps = {}) {
  try {
    if (hasLocalTrace(account, deps)) return SEED_STATES.EXISTS_ELSEWHERE
  } catch {
    return SEED_STATES.RECORDS_UNREADABLE // records we cannot read are not "no records"
  }
  const checks = remoteSources(account, deps).map((read) => Promise.resolve().then(read))

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(SEED_STATES.UNVERIFIED), deps.deadlineMs ?? EVIDENCE_DEADLINE_MS)
    const finish = (state) => {
      clearTimeout(timer)
      resolve(state)
    }
    // One positive settles it, whatever the other reads do.
    checks.forEach((c) => c.then((found) => found && finish(SEED_STATES.EXISTS_ELSEWHERE), () => {}))
    Promise.allSettled(checks).then((results) => {
      if (results.some((r) => r.status === 'fulfilled' && r.value)) return finish(SEED_STATES.EXISTS_ELSEWHERE)
      finish(results.some((r) => r.status === 'rejected') ? SEED_STATES.UNVERIFIED : SEED_STATES.NOT_FOUND)
    })
  })
}
