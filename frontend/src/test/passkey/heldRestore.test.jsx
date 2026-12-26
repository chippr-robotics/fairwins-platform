/** B-042 review: a key restored BESIDE the one in use is used for reading at once, with no reload. */
import { createElement } from 'react'
import { it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../lib/passkey/credentials', async (original) => ({
  ...(await original()),
  getAssertion: async () => ({ prfOutput: new Uint8Array(32).fill(5) }),
}))
vi.mock('../../connectors/passkey', () => ({ readSession: () => ({ credentialId: 'c' }) }))

import { WalletContext } from '../../contexts/WalletContext'
import { useOpenChallengeCodeVault } from '../../hooks/useOpenChallengeCodeVault'
import { restoreSeedPhrase } from '../../lib/passkey/encryption'
import { seedToPhrase } from '../../lib/passkey/recoveryPhrase'
import { onSeedChange } from '../../lib/passkey/seedChange'
import { addEntry, deriveVaultKeyFromSeed } from '../../lib/openChallenge/codeVault'

const account = '0xAbC0000000000000000000000000000000000001'
const MINE = new Uint8Array(32).fill(1)
const OLDER = new Uint8Array(32).fill(2)
const restore = (seed) => restoreSeedPhrase({ account, credentialId: 'c', phrase: seedToPhrase({ account, seed }) })

it('codes locked with the restored key open in the screen that is already there', async () => {
  await restore(MINE)
  addEntry(account, deriveVaultKeyFromSeed(OLDER), { code: 'from before' })
  addEntry(account, deriveVaultKeyFromSeed(MINE), { code: 'mine' })
  const wrapper = ({ children }) =>
    createElement(WalletContext.Provider, { value: { account, loginMethod: 'passkey' } }, children)
  const { result } = renderHook(() => useOpenChallengeCodeVault(), { wrapper })
  const codes = async () => {
    let out
    await act(async () => { out = await result.current.recoverCodes() })
    return out.map((e) => e.code).sort()
  }
  expect(await codes()).toEqual(['mine'])

  const walletCloses = vi.fn()
  const stop = onSeedChange(walletCloses)
  await act(async () => { expect((await restore(OLDER)).outcome).toBe('held') })
  stop()
  expect(await codes()).toEqual(['from before', 'mine'])
  expect(walletCloses).not.toHaveBeenCalled()
})
