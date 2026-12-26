/** B-038: what may, and may not, be read as "this account has no seed yet". */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const h = vi.hoisted(() => ({ readContract: vi.fn(), readPointer: vi.fn(), backupAvailable: true }))
vi.mock('../../chains/readContract', async (orig) => ({ ...(await orig()), readContract: (...a) => h.readContract(...a) }))
vi.mock('../../backup/backupRegistry', () => ({
  isBackupAvailable: () => h.backupAvailable,
  readPointer: (...a) => h.readPointer(...a),
}))

import { findSeedEvidence } from '../seedEvidence'
import { isNewAccount, markNewAccount, NEW_ACCOUNT_TTL_MS } from '../newAccount'
import { cohortChainIds } from '../../../config/networks'
import { getContractAddressForChain, isLocalOnlyChain } from '../../../config/contracts'
import { ledgerStore } from '../../bitcoin/wallet'

const ACCOUNT = '0xAaAa000000000000000000000000000000000001'
const KEY = '0x' + '11'.repeat(32)

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  h.backupAvailable = true
  h.readContract.mockReset().mockResolvedValue('0x')
  h.readPointer.mockReset().mockResolvedValue('')
})

describe('findSeedEvidence', () => {
  it('asks the key registry on every shipped chain that has one', async () => {
    expect(await findSeedEvidence(ACCOUNT)).toBe('not-found')
    const expected = cohortChainIds().filter((id) => !isLocalOnlyChain(id) && getContractAddressForChain('keyRegistry', id))
    expect(expected.length).toBeGreaterThan(0)
    expect(h.readContract.mock.calls.map(([id]) => id).sort()).toEqual(expected.sort())
    for (const [, call] of h.readContract.mock.calls) {
      expect(call).toMatchObject({ functionName: 'getPublicKey', args: [ACCOUNT] })
    }
  })

  it('a published key is evidence, even when every other read fails', async () => {
    h.readContract.mockResolvedValue(KEY)
    h.readPointer.mockResolvedValue(null)
    expect(await findSeedEvidence(ACCOUNT)).toBe('exists-elsewhere')
  })

  it('a stored backup is evidence', async () => {
    h.readPointer.mockResolvedValue('bafyold')
    expect(await findSeedEvidence(ACCOUNT)).toBe('exists-elsewhere')
  })

  it('a failed registry read is unverified, never "none"', async () => {
    h.readContract.mockRejectedValue(new Error('rpc down'))
    expect(await findSeedEvidence(ACCOUNT)).toBe('unverified')
  })

  it('an unreadable backup pointer is unverified, never "none"', async () => {
    h.readPointer.mockResolvedValue(null)
    expect(await findSeedEvidence(ACCOUNT)).toBe('unverified')
  })

  it('local records that throw are told apart from a chain that did not answer, and it does not reject', async () => {
    const hasVault = () => { throw new Error('corrupt') }
    expect(await findSeedEvidence(ACCOUNT, { hasVault })).toBe('records-unreadable')
  })

  it('a chain that never answers expires to unverified', async () => {
    h.readContract.mockReturnValue(new Promise(() => {}))
    expect(await findSeedEvidence(ACCOUNT, { deadlineMs: 20 })).toBe('unverified')
  })

  it('Bitcoin addresses already issued in this browser are evidence, with no network read', async () => {
    ledgerStore().set(ACCOUNT, 'bitcoin', { issued: [{ type: 'segwit', index: 0, address: 'bc1qx' }], preferredType: 'segwit' })
    expect(await findSeedEvidence(ACCOUNT)).toBe('exists-elsewhere')
    expect(h.readContract).not.toHaveBeenCalled()
  })
})

describe('new-account marker', () => {
  it('covers exactly the account and passkey this tab created', () => {
    expect(isNewAccount(ACCOUNT, 'cred-1')).toBe(false)
    markNewAccount(ACCOUNT, 'cred-1')
    expect(isNewAccount(ACCOUNT.toLowerCase(), 'cred-1')).toBe(true)
    expect(isNewAccount(ACCOUNT, 'cred-2')).toBe(false)
  })

  it('expires, because a restored tab brings it back', () => {
    markNewAccount(ACCOUNT, 'cred-1')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + NEW_ACCOUNT_TTL_MS + 1000)
    expect(isNewAccount(ACCOUNT, 'cred-1')).toBe(false)
    clock.mockRestore()
  })
})
