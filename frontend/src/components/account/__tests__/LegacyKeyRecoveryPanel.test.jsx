/**
 * Legacy key & word-list recovery panel (Recovery section, spec 062).
 *
 * Covers: session gating, the guided flow ending at SAVED (recovery completes
 * with no transfer), the audit call on save, the optional save-to-address-book
 * upsert, the optional all-asset sweep (balances → per-asset outcomes, partial
 * failure), and the stored-key list (unlock-to-move + remove). The recovery
 * library, address book, and audit source are mocked so the test drives the
 * component's orchestration; their internals are covered in their own suites.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axe } from 'vitest-axe'
import { __resetRuntimeForTests } from '../../../lib/native/runtime'

const mockWallet = {
  address: '0x' + 'a'.repeat(40), // passkey smart account → suggested destination
  provider: {},
  loginMethod: 'passkey',
  chainId: 137,
  isConnected: true,
}
vi.mock('../../../hooks/useWalletManagement', () => ({ useWallet: () => mockWallet }))

vi.mock('../../../config/networks', () => ({
  NETWORKS: { 137: { explorer: { baseUrl: 'https://polygonscan.com' } } },
  getNetwork: () => ({ name: 'Polygon', nativeCurrency: { symbol: 'MATIC' }, explorer: { baseUrl: 'https://polygonscan.com' } }),
  // The panel pulls in connectors/passkey (readSession), which resolves a passkey session's
  // chain from the build's home network (issue #1286).
  getCurrentChainId: () => 137,
}))

vi.mock('../../ui/AddressInput', () => ({
  default: ({ id, value, onChange, label }) => <input aria-label={label} id={id} value={value} onChange={onChange} />,
}))
vi.mock('../../ui/AddressBookButton', () => ({ default: () => <button type="button">Book</button> }))

// Address book hook — controlled.
const book = vi.hoisted(() => ({ findByAddress: vi.fn(), addContact: vi.fn(), updateContact: vi.fn() }))
vi.mock('../../../hooks/useAddressBook', () => ({ useAddressBook: () => book }))

// Audit source — spy.
const audit = vi.hoisted(() => ({ captureLegacyRecovery: vi.fn() }))
vi.mock('../../../data/ledger/sources/legacyRecoverySource', () => ({ captureLegacyRecovery: audit.captureLegacyRecovery }))

// Recovery library — fully controlled per test.
const lib = vi.hoisted(() => ({
  classifySecret: vi.fn(),
  encryptLegacySecret: vi.fn(),
  encryptLegacySecretWithPasskey: vi.fn(),
  decryptLegacySecret: vi.fn(),
  decryptLegacySecretWithPasskey: vi.fn(),
  quoteAllAssets: vi.fn(),
  sweepAllAssets: vi.fn(),
  checkUnconfirmed: vi.fn(),
  store: new Map(),
}))
vi.mock('../../../lib/recovery/legacyKeys', async (importOriginal) => ({
  NOT_SENT: (await importOriginal()).NOT_SENT,
  holdsUpTransfers: (await importOriginal()).holdsUpTransfers,
  isUnsettled: (await importOriginal()).isUnsettled,
  checkUnconfirmed: lib.checkUnconfirmed,
  classifySecret: lib.classifySecret,
  encryptLegacySecret: lib.encryptLegacySecret,
  encryptLegacySecretWithPasskey: lib.encryptLegacySecretWithPasskey,
  decryptLegacySecret: lib.decryptLegacySecret,
  decryptLegacySecretWithPasskey: lib.decryptLegacySecretWithPasskey,
  quoteAllAssets: lib.quoteAllAssets,
  sweepAllAssets: lib.sweepAllAssets,
  legacyKeyVault: () => ({
    list: () => Array.from(lib.store.values()).sort((a, b) => (b.importedAt || 0) - (a.importedAt || 0)),
    get: (a) => lib.store.get(String(a).toLowerCase()) ?? null,
    has: (a) => lib.store.has(String(a).toLowerCase()),
    set: (e) => lib.store.set(String(e.address).toLowerCase(), e),
    delete: (a) => lib.store.delete(String(a).toLowerCase()),
  }),
}))

import LegacyKeyRecoveryPanel from '../LegacyKeyRecoveryPanel'
import { describeEarlier, shortAddr, stopWaitingTerms, UNSAVED } from '../sweepCopy'
import { webLocks } from '../../../test/fixtures/webLocks'
import { STORE_KEY, forgetTransfers, listUnconfirmed, rememberTransfer } from '../../../lib/recovery/unconfirmedTransfers'

/** A quote as the library answers it. `fee: null` is an asset the network gave no usable fee for; a fourth entry is its `blocked`. */
const quoteOf = (...rows) => {
  const holdings = rows.map(([symbol, balance, fee, blocked]) => ({
    asset: { id: symbol, symbol, kind: symbol === 'MATIC' ? 'native' : 'erc20', decimals: symbol === 'USDC' ? 6 : 18 },
    balance, fee, feeLimit: fee == null ? null : (fee * 3n) / 2n,
    blocked: fee == null ? 'no-fee' : blocked ?? null,
  }))
  return {
    from: LEGACY_ADDR, holdings, unread: [], hasNative: rows.some(([symbol]) => symbol === 'MATIC'),
    networkFee: holdings.reduce((sum, h) => sum + (h.fee ?? 0n), 0n),
    networkFeeLimit: holdings.reduce((sum, h) => sum + (h.feeLimit ?? 0n), 0n),
  }
}

const LEGACY_ADDR = '0x' + 'f'.repeat(40)
const DEST = mockWallet.address

beforeEach(() => {
  localStorage.clear()
  lib.store.clear()
  vi.clearAllMocks()
  lib.classifySecret.mockReturnValue({ kind: 'empty' })
})

async function importToSaved(user, kind = 'privateKey') {
  await user.click(screen.getByRole('button', { name: 'Recover a legacy key' }))
  await user.click(screen.getByRole('button', { name: 'Get started' }))
  lib.classifySecret.mockReturnValue({ kind, address: LEGACY_ADDR, secret: '0xkey' })
  await user.type(screen.getByLabelText('Private key or recovery word list'), '0xkey')
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await user.type(screen.getByLabelText('Passphrase'), 'longenough')
  await user.type(screen.getByLabelText('Confirm passphrase'), 'longenough')
  await user.click(screen.getByRole('button', { name: 'Encrypt & save' }))
  await screen.findByTestId('lkr-saved')
}

// The panel is a COLLAPSED accordion section on the Recovery tab, so tests open
// the section first — the same order a member does it in. (jsdom does not
// enforce `inert`, so skipping the expand would pass here and fail in a browser.)
function renderPanel(props = {}) {
  const utils = render(<LegacyKeyRecoveryPanel {...props} />)
  fireEvent.click(screen.getByRole('button', { name: /legacy key & word-list recovery/i }))
  return utils
}

describe('describeEarlier — another destination is entered now', () => {
  const to = '0x' + 'AB'.repeat(20)
  const say = (state, destination) => describeEarlier({ asset: { symbol: 'USDC' }, state, to }, destination)
  const SENT = 'Your earlier USDC transfer went through.'

  it('names where it went, or would go', () => {
    expect(say('sent', DEST)).toBe(`${SENT} It went to 0xABAB…ABAB, not to the destination you entered now.`)
    expect(say('waiting', DEST)).toMatch(/ If the earlier one goes through, it goes to 0xABAB…ABAB, not to the destination you entered now\.$/)
  })

  it('says nothing of it when it moved nothing, or when it is the same address', () => {
    expect(say('reverted', DEST)).toBe('Your earlier USDC transfer failed on the network and moved nothing.')
    expect(say('sent', to.toLowerCase())).toBe(SENT)
  })

  it.each(['waiting', 'behind', 'unread', 'missing'])('says it may still go there only while it can: %s', (state) => {
    expect(say(state, DEST)).toMatch(/ If the earlier one goes through, it goes to 0xABAB…ABAB, not to the destination you entered now\.$/)
  })

  it.each(['mined', 'closed'])('says where it was for once it is over: %s', (state) => {
    expect(say(state, DEST)).toMatch(/ It was for 0xABAB…ABAB, not to the destination you entered now\.$/)
    expect(say(state, DEST)).not.toMatch(/If the earlier one goes through/)
  })

  it('names no destination entered now when there is none', () => {
    expect(say('sent', '')).toBe(`${SENT} It went to 0xABAB…ABAB.`)
  })

  const unsaved = (state, over) => describeEarlier({ asset: { symbol: 'USDC' }, state, to, unsaved: true, ...over }, to)
  it.each([['waiting'], ['behind'], ['unread'], ['missing'], ['behind', { setAside: true }]])('says a transfer the browser could not save is lost on a reload: %s %o', (state, over) => {
    expect(unsaved(state, over)).toContain(UNSAVED)
    expect(unsaved(state, over)).not.toMatch(/only this browser remembers/i)
  })
  it.each(['sent', 'reverted', 'mined', 'closed'])('does not ask for the page to stay open once it is settled: %s', (state) => {
    expect(unsaved(state)).not.toContain('reload')
  })

  it('always says where one goes that the member stopped waiting for', () => {
    const said = describeEarlier({ asset: { symbol: 'USDC' }, state: 'behind', to, setAside: true }, to)
    expect(said).toMatch(/^You stopped waiting for an earlier USDC transfer\. It can still go through, so do not send more USDC to this account/)
    expect(said).toMatch(/ If the earlier one goes through, it goes to 0xABAB…ABAB\.$/)
  })

  it('tells what stopping means before it is done: where it goes, a fee, more funds, and another asset', () => {
    const terms = stopWaitingTerms({ asset: { symbol: 'USDC' }, to }).join('\n')
    for (const said of [/may still go through later\. If it does, it goes to 0xABAB…ABAB/, /and the new transfer goes through, it takes all the USDC this account holds\. The earlier one then finds nothing to move\. It can still cost this account a network fee\. If the new one does not go through, the earlier one can still move the USDC\./,
      /If more USDC arrives .*can send it to 0xABAB…ABAB\. Do not send more USDC/, /take the place of one of the new ones/, /We keep the record/]) expect(terms).toMatch(said)
    expect(terms).not.toMatch(/nonce/i)
    const coin = stopWaitingTerms({ asset: { symbol: 'POL', kind: 'native' }, to }).join('\n')
    expect(coin).toContain('and the new transfer goes through, it takes all the POL this account holds, except what is kept for the network fee. The earlier one then usually finds too little to move. If the new one does not go through')
  })
})

describe('LegacyKeyRecoveryPanel', () => {
  it('renders nothing when disconnected', () => {
    mockWallet.isConnected = false
    const { container } = render(<LegacyKeyRecoveryPanel />)
    expect(container).toBeEmptyDOMElement()
    mockWallet.isConnected = true
  })

  it('completes recovery at SAVED without any transfer, and writes the audit record', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, kind: 'privateKey', address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    renderPanel()
    await importToSaved(user)

    // Recovery is complete on its own — the SAVED screen, no transfer required.
    expect(screen.getByTestId('lkr-saved')).toHaveTextContent(/stored encrypted/i)
    expect(lib.encryptLegacySecret).toHaveBeenCalledWith(expect.objectContaining({ passphrase: 'longenough' }))
    // Audit written with address + type, never a secret.
    expect(audit.captureLegacyRecovery).toHaveBeenCalledWith(
      DEST, 137, { recoveredAddress: LEGACY_ADDR, source: 'privateKey' }
    )
    // Closing here (Done) leaves recovery complete without moving funds.
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
  })

  it('protects the key with biometrics (no passphrase) when a passkey is available', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecretWithPasskey.mockResolvedValue({ v: 2, protection: 'passkey', address: LEGACY_ADDR, credentialId: 'cred-1', importedAt: 1, ct: 'x' })
    // deps.readSession makes a passkey credential available → biometric-first.
    render(<LegacyKeyRecoveryPanel deps={{ readSession: () => ({ credentialId: 'cred-1' }) }} />)
    await user.click(screen.getByRole('button', { name: 'Recover a legacy key' }))
    await user.click(screen.getByRole('button', { name: 'Get started' }))
    lib.classifySecret.mockReturnValue({ kind: 'privateKey', address: LEGACY_ADDR, secret: '0xkey' })
    await user.type(screen.getByLabelText('Private key or recovery word list'), '0xkey')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // Biometric step: no passphrase fields, a "Protect with biometrics" action.
    expect(screen.queryByLabelText('Passphrase')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Protect with biometrics' }))
    await waitFor(() =>
      expect(lib.encryptLegacySecretWithPasskey).toHaveBeenCalledWith(expect.objectContaining({ credentialId: 'cred-1' }))
    )
    expect(lib.encryptLegacySecret).not.toHaveBeenCalled()
    expect(await screen.findByTestId('lkr-saved')).toBeInTheDocument()
  })

  it('goes straight to the passphrase in the iOS app, where a passkey cannot protect the key', async () => {
    vi.stubGlobal('webkit', { messageHandlers: { bridge: {} } })
    __resetRuntimeForTests()
    try {
      const user = userEvent.setup()
      render(<LegacyKeyRecoveryPanel deps={{ readSession: () => ({ credentialId: 'cred-1' }) }} />)
      await user.click(screen.getByRole('button', { name: 'Recover a legacy key' }))
      await user.click(screen.getByRole('button', { name: 'Get started' }))
      lib.classifySecret.mockReturnValue({ kind: 'privateKey', address: LEGACY_ADDR, secret: '0xkey' })
      await user.type(screen.getByLabelText('Private key or recovery word list'), '0xkey')
      await user.click(screen.getByRole('button', { name: 'Continue' }))
      expect(screen.getByLabelText('Passphrase')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /biometrics/i })).toBeNull()
    } finally {
      vi.unstubAllGlobals()
      __resetRuntimeForTests()
    }
  })

  it('lets the member fall back to a passphrase from the biometric step', async () => {
    const user = userEvent.setup()
    render(<LegacyKeyRecoveryPanel deps={{ readSession: () => ({ credentialId: 'cred-1' }) }} />)
    await user.click(screen.getByRole('button', { name: 'Recover a legacy key' }))
    await user.click(screen.getByRole('button', { name: 'Get started' }))
    lib.classifySecret.mockReturnValue({ kind: 'privateKey', address: LEGACY_ADDR, secret: '0xkey' })
    await user.type(screen.getByLabelText('Private key or recovery word list'), '0xkey')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(screen.getByRole('button', { name: 'Use a passphrase instead' }))
    expect(screen.getByLabelText('Passphrase')).toBeInTheDocument()
  })

  it('unlocks a biometric-protected stored key without a passphrase', async () => {
    lib.store.set(LEGACY_ADDR.toLowerCase(), { protection: 'passkey', kind: 'privateKey', address: LEGACY_ADDR, importedAt: 42, credentialId: 'cred-1', ct: 'x' })
    lib.decryptLegacySecretWithPasskey.mockResolvedValue('0xkey')
    lib.quoteAllAssets.mockResolvedValue({ from: LEGACY_ADDR, holdings: [], unread: [], nativeGasReserve: 1n, hasNative: false })
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('button', { name: 'Move funds' }))
    // No passphrase field — biometric unlock button instead.
    expect(screen.queryByLabelText('Passphrase')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Unlock with biometrics' }))
    await waitFor(() => expect(lib.decryptLegacySecretWithPasskey).toHaveBeenCalled())
    expect(await screen.findByLabelText('Destination smart account')).toBeInTheDocument()
  })

  it('suggests BIP-39 completions while typing a word list', async () => {
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('button', { name: 'Recover a legacy key' }))
    await user.click(screen.getByRole('button', { name: 'Get started' }))
    lib.classifySecret.mockReturnValue({ kind: 'invalid' })
    await user.type(screen.getByLabelText('Private key or recovery word list'), 'legal winner aban')
    // A completion chip for the partial word appears; clicking it completes the word.
    const chip = await screen.findByRole('button', { name: 'abandon' })
    await user.click(chip)
    expect(screen.getByLabelText('Private key or recovery word list')).toHaveValue('legal winner abandon ')
  })

  it('blocks continuing when passphrases do not match', async () => {
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('button', { name: 'Recover a legacy key' }))
    await user.click(screen.getByRole('button', { name: 'Get started' }))
    lib.classifySecret.mockReturnValue({ kind: 'mnemonic', address: LEGACY_ADDR, secret: 'a b c' })
    await user.type(screen.getByLabelText('Private key or recovery word list'), 'a b c')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.type(screen.getByLabelText('Passphrase'), 'longenough')
    await user.type(screen.getByLabelText('Confirm passphrase'), 'different1')
    expect(screen.getByRole('button', { name: 'Encrypt & save' })).toBeDisabled()
    expect(lib.encryptLegacySecret).not.toHaveBeenCalled()
  })

  it('saves the recovered account to the address book (upsert)', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    book.findByAddress.mockReturnValue(null) // not yet in book → addContact
    renderPanel()
    await importToSaved(user)

    await user.click(screen.getByRole('button', { name: 'Save to address book' }))
    expect(book.addContact).toHaveBeenCalledWith(
      expect.objectContaining({ addresses: [expect.objectContaining({ address: LEGACY_ADDR, chainId: 137 })] })
    )
    expect(await screen.findByText(/Saved to your address book/i)).toBeInTheDocument()
  })

  it('moves all supported assets to the smart account and shows per-asset outcomes', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5_000_000n, 1n], ['MATIC', 10n ** 17n, 1n]))
    lib.sweepAllAssets.mockResolvedValue([
      { asset: { symbol: 'USDC' }, status: 'sent', txHash: '0x1' },
      { asset: { symbol: 'MATIC' }, status: 'sent', txHash: '0x2' },
    ])
    renderPanel()
    await importToSaved(user)

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move funds' }))
    expect(screen.getByLabelText('Destination smart account')).toHaveValue(DEST)
    await user.click(screen.getByRole('button', { name: 'Check balances' }))
    await waitFor(() => expect(screen.getByText('USDC')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Transfer all' }))
    await waitFor(() => expect(lib.sweepAllAssets).toHaveBeenCalledWith(expect.objectContaining({ to: DEST, chainId: 137 })))
    expect(await screen.findByText(/Funds moved to your smart account/i)).toBeInTheDocument()
  })

  it('keeps a partial failure visible instead of declaring success', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5_000_000n, 1n], ['MATIC', 10n ** 17n, 1n]))
    lib.sweepAllAssets.mockResolvedValue([
      { asset: { symbol: 'USDC' }, status: 'failed', error: 'reverted' },
      { asset: { symbol: 'MATIC' }, status: 'sent', txHash: '0x2' },
    ])
    renderPanel()
    await importToSaved(user)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move funds' }))
    await user.click(screen.getByRole('button', { name: 'Check balances' }))
    await waitFor(() => expect(screen.getByText('USDC')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Transfer all' }))
    // Failure is shown; we do NOT advance to the success screen.
    expect(await screen.findByText(/failed — reverted/i)).toBeInTheDocument()
    expect(screen.queryByText(/Funds moved to your smart account/i)).not.toBeInTheDocument()
  })

  it('discloses the estimated fee and blocks transfer when there is no native for gas', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    // Tokens present but zero native ⇒ cannot pay gas ⇒ transfer must be blocked.
    lib.quoteAllAssets.mockResolvedValue({
      from: LEGACY_ADDR,
      holdings: [{ asset: { id: 'usdc', symbol: 'USDC', decimals: 6 }, balance: 5_000_000n }],
      unread: [],
      nativeGasReserve: 0n,
      hasNative: false,
    })
    renderPanel()
    await importToSaved(user)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move funds' }))
    await user.click(screen.getByRole('button', { name: 'Check balances' }))
    await waitFor(() => expect(screen.getByText('USDC')).toBeInTheDocument())
    expect(screen.getByText(/no MATIC to pay network fees/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
    expect(lib.sweepAllAssets).not.toHaveBeenCalled()
  })

  it('discloses the estimated network fee before signing', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    // 0.03 for the token and 0.02 for the coin: the total is shown, not the coin's fee alone.
    const quoted = quoteOf(['USDC', 5_000_000n, 3n * 10n ** 16n], ['MATIC', 10n ** 18n, 2n * 10n ** 16n])
    lib.quoteAllAssets.mockResolvedValue(quoted)
    lib.sweepAllAssets.mockResolvedValue([])
    renderPanel()
    await importToSaved(user)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move funds' }))
    await user.click(screen.getByRole('button', { name: 'Check balances' }))
    expect(await screen.findByText(/Estimated network fee/i)).toBeInTheDocument()
    expect(screen.getByText(/≈ 0.05 MATIC/)).toBeInTheDocument()
    expect(screen.getByText('Network fee limit').nextSibling).toHaveTextContent('0.075 MATIC')

    // And what was shown is what the sweep is held to.
    await user.click(screen.getByRole('button', { name: 'Transfer all' }))
    await waitFor(() => expect(lib.sweepAllAssets).toHaveBeenCalledWith(expect.objectContaining({ quoted })))
  })

  let panel
  const checkBalances = async (user, props) => {
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    panel = renderPanel(props)
    await importToSaved(user)
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move funds' }))
    await user.click(screen.getByRole('button', { name: 'Check balances' }))
  }

  it.each([[true, 'says'], [false, 'does not say']])('with hasL1DataFee %s, %s that the final fee can be above the limit', async (hasL1DataFee) => {
    lib.quoteAllAssets.mockResolvedValue({ ...quoteOf(['MATIC', 10n ** 18n, 2n * 10n ** 16n]), hasL1DataFee })
    await checkBalances(userEvent.setup())
    expect(await screen.findByText('Network fee limit')).toBeInTheDocument()
    const sentence = 'On this network part of the fee is set when the transaction is included, so the final fee can be higher than this limit.'
    expect(screen.queryAllByText(sentence)).toHaveLength(hasL1DataFee ? 1 : 0)
  })

  it('names an asset with no usable fee, and still offers the rest', async () => {
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5_000_000n, null], ['MATIC', 10n ** 18n, 2n * 10n ** 16n]))
    await checkBalances(userEvent.setup())
    expect(await screen.findByText(/No network fee could be worked out for USDC, so nothing will be sent for it\. The token may be refusing the transfer, or the network did not answer\. Check balances again\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeEnabled()
  })

  it('shows no fee figure and offers no transfer when the network gave no fee at all', async () => {
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5_000_000n, null], ['MATIC', 10n ** 18n, null]))
    await checkBalances(userEvent.setup())
    expect(await screen.findByText(/worked out for USDC, MATIC, so nothing will be sent for them\. The destination may not accept the transfer, or the network did not give a usable answer\./)).toBeInTheDocument()
    expect(screen.queryByText('Estimated network fee')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
  })

  it('names an asset whose balance could not be read, and still offers the rest', async () => {
    lib.quoteAllAssets.mockResolvedValue({ ...quoteOf(['MATIC', 10n ** 18n, 2n * 10n ** 16n]), unread: [{ symbol: 'USDC' }] })
    await checkBalances(userEvent.setup())
    expect(await screen.findByText('USDC could not be read, so it will not be moved. Check balances again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeEnabled()
  })

  it('does not say the account has no coin when the coin could not be read', async () => {
    lib.quoteAllAssets.mockResolvedValue({ ...quoteOf(['USDC', 5_000_000n, 2n * 10n ** 16n]), unread: [{ symbol: 'MATIC' }], hasNative: null })
    await checkBalances(userEvent.setup())
    expect(await screen.findByText(/^MATIC could not be read, so it will not be moved/)).toBeInTheDocument()
    expect(screen.queryByText(/has no MATIC/)).not.toBeInTheDocument()
    expect(screen.getByText('Network fee limit')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeEnabled()
  })

  it('does not say nothing was found when nothing could be read', async () => {
    lib.quoteAllAssets.mockResolvedValue({ ...quoteOf(), unread: [{ symbol: 'USDC' }, { symbol: 'MATIC' }], hasNative: null })
    await checkBalances(userEvent.setup())
    expect(await screen.findByText(/^USDC, MATIC could not be read, so they will not be moved/)).toBeInTheDocument()
    expect(screen.queryByText(/No supported-asset balances found/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
  })

  it('withdraws the quote when the destination changes', async () => {
    const user = userEvent.setup()
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 18n, 2n * 10n ** 16n]))
    await checkBalances(user)
    expect(await screen.findByText('Network fee limit')).toBeInTheDocument()

    const destination = screen.getByLabelText('Destination smart account')
    await user.clear(destination)
    await user.type(destination, '0x' + 'e'.repeat(40))
    expect(screen.queryByText('Network fee limit')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
  })

  it('withdraws the quote when the network changes, until balances are checked again', async () => {
    const user = userEvent.setup()
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 18n, 2n * 10n ** 16n]))
    const chainId = mockWallet.chainId
    try {
      await checkBalances(user)
      expect(await screen.findByText('Network fee limit')).toBeInTheDocument()

      mockWallet.chainId = 1
      panel.rerender(<LegacyKeyRecoveryPanel />)
      expect(screen.queryByText('Network fee limit')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()

      await user.click(screen.getByRole('button', { name: 'Check balances' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Transfer all' })).toBeEnabled())
    } finally {
      mockWallet.chainId = chainId
    }
  })

  describe('a balance check still running when another account is opened', () => {
    const OTHER = '0x' + 'a'.repeat(40)
    const quoted = quoteOf(['MATIC', 10n ** 18n, 2n * 10n ** 16n])

    /** Check `LEGACY_ADDR`, close the sheet before the answer, and open the other account's sheet. */
    const openOther = async (user) => {
      lib.store.set(OTHER, { address: OTHER, kind: 'privateKey', protection: 'passkey', importedAt: 2 })
      lib.decryptLegacySecretWithPasskey.mockResolvedValue('0xother')
      let late
      lib.quoteAllAssets.mockImplementationOnce(() => new Promise((resolve, reject) => { late = { resolve, reject } }))
      await checkBalances(user)
      await user.click(screen.getByRole('button', { name: 'Do this later' }))
      const row = within(screen.getByRole('list', { name: /Recovered legacy keys/ })).getAllByRole('listitem')[0]
      await user.click(within(row).getByRole('button', { name: 'Move funds' }))
      await user.click(screen.getByRole('button', { name: 'Unlock with biometrics' }))
      await screen.findByRole('button', { name: 'Check balances' })
      return late
    }

    it('is not shown as the other account’s', async () => {
      const late = await openOther(userEvent.setup())
      await act(async () => late.resolve(quoted))
      expect(screen.queryByText('Network fee limit')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
    })

    it('does not replace the other account’s own quote, or report its failure there', async () => {
      const user = userEvent.setup()
      const late = await openOther(user)
      lib.quoteAllAssets.mockResolvedValue(quoted)
      await user.click(screen.getByRole('button', { name: 'Check balances' }))
      expect(await screen.findByText('Network fee limit')).toBeInTheDocument()
      await act(async () => late.reject(new Error('too late')))
      expect(screen.queryByText(/too late/)).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Transfer all' })).toBeEnabled()
    })
  })

  it('says why an asset was skipped', async () => {
    const user = userEvent.setup()
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 5n, 2n]))
    lib.sweepAllAssets.mockResolvedValue([{ asset: { symbol: 'MATIC' }, status: 'skipped', error: 'Not enough to cover the network fee.' }])
    await checkBalances(user)
    await user.click(await screen.findByRole('button', { name: 'Transfer all' }))
    expect(await screen.findByText('skipped — Not enough to cover the network fee.')).toBeInTheDocument()
  })

  describe('what it says when a transfer ends', () => {
    const COIN = { symbol: 'MATIC' }
    const USDC = { kind: 'erc20', address: '0x' + 'c'.repeat(40), symbol: 'USDC' }
    const transfer = async (results) => {
      const user = userEvent.setup()
      lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5_000_000n, 1n], ['MATIC', 10n ** 17n, 1n]))
      // As the library does it: a transfer is announced when it is signed, and its outcome follows.
      lib.sweepAllAssets.mockImplementation(async ({ onSigned, onProgress }) => {
        for (const o of results) {
          if (o.txHash) onSigned(o)
          onProgress(o)
        }
        return results
      })
      await checkBalances(user)
      audit.captureLegacyRecovery.mockClear()
      await user.click(await screen.findByRole('button', { name: 'Transfer all' }))
      expect(audit.captureLegacyRecovery).not.toHaveBeenCalled()
    }
    const succeeded = () => screen.queryAllByText(/funds moved/i).length > 0

    it('says the funds moved when everything that had a balance moved', async () => {
      await transfer([{ asset: USDC, status: 'sent' }, { asset: COIN, status: 'skipped', reason: 'empty' }])
      expect(await screen.findByText('✓ Funds moved to your smart account.')).toBeInTheDocument()
    })

    it('names the coin that stayed, and withdraws balances that are no longer true', async () => {
      await transfer([{ asset: USDC, status: 'sent' }, { asset: COIN, status: 'skipped', reason: 'below-fee' }])
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /^Not everything was moved\. Moved: USDC\. Not moved: MATIC \(not enough MATIC to pay the network fee\)\. Check balances again to try the rest\.$/,
      )
      expect(succeeded()).toBe(false)
      expect(screen.queryByText('Network fee limit')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
    })

    it('says nothing was moved when every asset stayed', async () => {
      await transfer([{ asset: USDC, status: 'failed', reason: 'unread' }, { asset: COIN, status: 'skipped', reason: 'below-fee' }])
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /^Nothing was moved\. Not moved: USDC \(the balance could not be read\), MATIC \(not enough MATIC to pay the network fee\)\.$/,
      )
      expect(succeeded()).toBe(false)
    })

    it('says nothing was moved when the account was empty by then', async () => {
      await transfer([])
      expect(await screen.findByRole('alert')).toHaveTextContent(/^Nothing was moved\. We found no supported assets left in this account on Polygon\.$/)
      expect(succeeded()).toBe(false)
    })

    it('names an asset that was emptied in between, and does not call it a success', async () => {
      await transfer([{ asset: USDC, status: 'skipped', reason: 'gone' }, { asset: COIN, status: 'sent' }])
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /^Not everything was moved\. Moved: MATIC\. Not moved: USDC \(the balance was gone when we came to move it\)\.$/,
      )
      expect(succeeded()).toBe(false)
    })

    it('shows the transaction to check, and offers no second transfer, when one is not confirmed', async () => {
      const txHash = '0x' + 'ab'.repeat(32)
      await transfer([{ asset: USDC, status: 'uncertain', error: 'could not tell', txHash }, { asset: COIN, status: 'skipped', reason: 'not-tried' }])
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /^We could not confirm whether USDC moved\. Not moved: MATIC \(not tried, because an earlier transfer is not confirmed\)\.$/,
      )
      expect(screen.getByRole('link', { name: /view transaction/i })).toHaveAttribute('href', `https://polygonscan.com/tx/${txHash}`)
      expect(screen.queryByText('Network fee limit')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Transfer all' })).not.toBeInTheDocument()
    })

    describe('checking again after one was not confirmed', () => {
      const txHash = '0x' + 'ab'.repeat(32)
      const again = async (states) => {
        await transfer([{ asset: USDC, status: 'uncertain', error: 'could not tell', txHash, nonce: 7 }])
        await screen.findByText(/could not tell/)
        lib.checkUnconfirmed.mockImplementation(async ({ transfers }) => states.map((state, i) => ({ ...transfers[i], state })))
        await userEvent.click(screen.getByRole('button', { name: 'Check balances' }))
        await screen.findByText('Network fee limit')
        expect(screen.queryByText(/could not tell/), 'the old result is gone').not.toBeInTheDocument()
        expect(lib.checkUnconfirmed).toHaveBeenLastCalledWith(expect.objectContaining({
          from: LEGACY_ADDR, chainId: 137, transfers: [expect.objectContaining({ txHash, nonce: 7 })],
        }))
        return screen.getByRole('button', { name: 'Transfer all' })
      }

      it.each([
        ['waiting', /^An earlier USDC transfer is not confirmed yet, so nothing can be sent\. Check balances again later\. Only this browser remembers it\. Until it is confirmed, do not send from this account on another device or clear this browser’s data\.$/],
        ['behind', /^The network’s record of this account is behind an earlier USDC transfer, so nothing can be sent\. Check balances again shortly\. If this does not change, try another RPC endpoint in Network settings\. Only this browser remembers it\./],
        ['unread', /^We could not check an earlier USDC transfer, so nothing can be sent yet\. Check balances again\.$/],
      ])('offers no transfer while it is %s, and says so', async (state, sentence) => {
        expect(await again([state])).toBeDisabled()
        expect(screen.getByText(sentence)).toBeInTheDocument()
        expect(screen.getByRole('link', { name: /view transaction/i })).toHaveAttribute('href', `https://polygonscan.com/tx/${txHash}`)
      })

      it('offers it when there is no record of it, says what that means, and tells the sweep', async () => {
        const button = await again(['missing'])
        expect(screen.getByText(/^The network has no record of an earlier USDC transfer\. If you transfer again, the new one takes its place, and at most one of the two can go through\.$/)).toBeInTheDocument()
        await userEvent.click(button)
        expect(lib.sweepAllAssets).toHaveBeenLastCalledWith(expect.objectContaining({ unconfirmed: [expect.objectContaining({ txHash, nonce: 7, asset: USDC })] }))
      })

      it('asks about it before it reads the balances', async () => {
        await again(['missing'])
        const last = (fn) => fn.mock.invocationCallOrder.at(-1)
        expect(last(lib.checkUnconfirmed)).toBeLessThan(last(lib.quoteAllAssets))
      })

      it('names the earlier destination when another is entered now, and keeps it after a refused retry', async () => {
        await again(['missing'])
        const other = '0x' + '9'.repeat(40)
        const input = screen.getByLabelText('Destination smart account')
        await userEvent.clear(input)
        await userEvent.type(input, other)
        const check = async () => {
          await userEvent.click(screen.getByRole('button', { name: 'Check balances' }))
          expect(await screen.findByText(new RegExp(`at most one of the two can go through\\. If the earlier one goes through, it goes to ${shortAddr(DEST)}, not to the destination you entered now\\.$`))).toBeInTheDocument()
        }
        await check()
        await userEvent.click(screen.getByRole('button', { name: 'Transfer all' }))
        await screen.findByText(/could not tell/)
        await check()
        expect(lib.checkUnconfirmed.mock.lastCall[0].transfers).toHaveLength(1)
      })

      it.each([
        ['sent', 'Your earlier USDC transfer went through.'],
        ['reverted', 'Your earlier USDC transfer failed on the network and moved nothing.'],
        ['mined', 'Your earlier USDC transfer was processed, but we could not read whether it succeeded. Check it before sending again.'],
        ['closed', 'We could not find your earlier USDC transfer, and another transaction may have taken its place. If it has not gone through already, it never will.'],
      ])('says how it ended, once, when it is %s, and then forgets it', async (state, sentence) => {
        const line = (text, el) => el.tagName === 'P' && el.textContent.startsWith(`${sentence} View transaction`)
        expect(await again([state])).toBeEnabled()
        expect(screen.getByText(line)).toBeInTheDocument()
        lib.checkUnconfirmed.mockClear()
        await userEvent.click(screen.getByRole('button', { name: 'Check balances' }))
        await waitFor(() => expect(lib.quoteAllAssets).toHaveBeenCalledTimes(3))
        expect(lib.checkUnconfirmed).not.toHaveBeenCalled()
        await waitFor(() => expect(screen.queryByText(line)).not.toBeInTheDocument())
      })

      it('does not tell the sweep of a settled one', async () => {
        await userEvent.click(await again(['sent']))
        expect(lib.sweepAllAssets).toHaveBeenLastCalledWith(expect.objectContaining({ unconfirmed: [] }))
      })

      it('still knows of it when the sheet was closed and the account opened again', async () => {
        await transfer([{ asset: USDC, status: 'uncertain', error: 'could not tell', txHash, nonce: 7 }])
        await screen.findByText(/could not tell/)
        lib.decryptLegacySecret.mockResolvedValue('0xkey')
        lib.checkUnconfirmed.mockImplementation(async ({ transfers }) => transfers.map((t) => ({ ...t, state: 'waiting' })))
        await userEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1))
        const row = within(screen.getByRole('list', { name: /Recovered legacy keys/ })).getAllByRole('listitem')[0]
        await userEvent.click(within(row).getByRole('button', { name: 'Move funds' }))
        await userEvent.type(screen.getByLabelText('Passphrase'), 'unlockme1')
        await userEvent.click(screen.getByRole('button', { name: 'Unlock' }))
        await userEvent.click(await screen.findByRole('button', { name: 'Check balances' }))
        expect(await screen.findByText(/^An earlier USDC transfer is not confirmed yet/)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
      })
    })

    describe('what this browser remembers of a transfer', () => {
      const txHash = '0x' + 'ab'.repeat(32)
      const open = { asset: USDC, status: 'uncertain', error: 'could not tell', txHash, nonce: 7 }
      const remembered = () => listUnconfirmed(DEST, { account: LEGACY_ADDR, chainId: 137 })
      const fact = { account: LEGACY_ADDR, chainId: 137, asset: USDC, to: DEST, txHash, nonce: 7 }
      const answers = (state) => lib.checkUnconfirmed.mockImplementation(async ({ transfers }) => transfers.map((t) => ({ ...t, state })))
      const ENDED = /^Your earlier USDC transfer went through\./
      const check = () => userEvent.click(screen.getByRole('button', { name: 'Check balances' }))

      it('is asked about after a reload, and holds up the next transfer', async () => {
        await transfer([open])
        await screen.findByText(/could not tell/)
        cleanup()
        lib.store.clear()
        answers('waiting')
        await checkBalances(userEvent.setup())
        expect(await screen.findByText(/^An earlier USDC transfer is not confirmed yet/)).toBeInTheDocument()
        expect(lib.checkUnconfirmed).toHaveBeenCalledWith(expect.objectContaining({ transfers: [expect.objectContaining({ txHash, nonce: 7 })] }))
        expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
        expect(remembered()).toHaveLength(1)
      })

      it('is written down while the transfer is still being waited for', async () => {
        lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5_000_000n, 1n], ['MATIC', 10n ** 17n, 1n]))
        let finish
        lib.sweepAllAssets.mockImplementation(({ onSigned, onProgress }) => {
          onSigned(open)
          return new Promise((resolve) => { finish = () => { onProgress({ ...open, status: 'sent' }); resolve([]) } })
        })
        await checkBalances(userEvent.setup())
        await userEvent.click(await screen.findByRole('button', { name: 'Transfer all' }))
        expect(remembered()).toMatchObject([{ txHash, to: DEST }])
        cleanup()
        await act(async () => finish())
        expect(remembered(), 'nobody saw how it ended').toHaveLength(1)
      })

      it.each([['sent', {}], ['failed', { reason: 'failed', error: 'refused' }]])('is forgotten when its outcome, %s, is on screen', async (status, rest) => {
        await transfer([{ ...open, ...rest, status }])
        await waitFor(() => expect(screen.queryByText('Transferring…')).not.toBeInTheDocument())
        expect(lib.sweepAllAssets).toHaveBeenCalled()
        expect(remembered()).toEqual([])
      })

      it('is kept when the very same transfer is signed again and refused', async () => {
        rememberTransfer(DEST, fact)
        answers('missing')
        await transfer([{ ...open, status: 'failed', reason: 'failed', error: 'refused' }])
        await screen.findByText(/refused/)
        expect(remembered()).toHaveLength(1)
      })

      it('shows how it ended when the destination changed after the check, and only then forgets it', async () => {
        rememberTransfer(DEST, fact)
        answers('sent')
        lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 17n, 1n]))
        await checkBalances(userEvent.setup())
        await screen.findByText(ENDED)
        fireEvent.change(screen.getByLabelText('Destination smart account'), { target: { value: '0x' + '9'.repeat(40) } })
        expect(screen.queryByText('Network fee limit'), 'the quote is withdrawn').not.toBeInTheDocument()
        expect(screen.getByText(ENDED)).toHaveTextContent(`It went to ${shortAddr(DEST)}, not to the destination you entered now.`)
        expect(remembered()).toEqual([])
      })

      it('shows how it ended when the destination changed while the check was running', async () => {
        rememberTransfer(DEST, fact)
        answers('sent')
        let quoted
        lib.quoteAllAssets.mockImplementation(() => new Promise((resolve) => { quoted = resolve }))
        await checkBalances(userEvent.setup())
        await waitFor(() => expect(lib.quoteAllAssets).toHaveBeenCalled())
        fireEvent.change(screen.getByLabelText('Destination smart account'), { target: { value: '0x' + '9'.repeat(40) } })
        expect(remembered(), 'not shown yet').toHaveLength(1)
        await act(async () => quoted(quoteOf(['MATIC', 10n ** 17n, 1n])))
        expect(screen.getByText(ENDED)).toBeInTheDocument()
        expect(remembered()).toEqual([])
      })

      it.each([
        ['the balances could not be read', () => lib.quoteAllAssets.mockRejectedValue(new Error('no answer')), () => screen.findByText(/Could not read balances/)],
        ['the sheet was closed during the check', () => {
          lib.quoteAllAssets.mockImplementation(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Do this later' }))
            return quoteOf(['MATIC', 10n ** 17n, 1n])
          })
        }, () => waitFor(() => expect(screen.queryByRole('button', { name: 'Check balances' })).not.toBeInTheDocument())],
      ])('is kept when %s, because its ending was not shown', async (_why, arrange, happened) => {
        rememberTransfer(DEST, fact)
        answers('sent')
        arrange()
        await checkBalances(userEvent.setup())
        await happened()
        expect(screen.queryByText(ENDED)).not.toBeInTheDocument()
        expect(remembered()).toHaveLength(1)
      })

      it('stops a transfer when another tab sent one since the check', async () => {
        lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 17n, 1n]))
        await checkBalances(userEvent.setup())
        await screen.findByText('Network fee limit')
        rememberTransfer(DEST, fact)
        await userEvent.click(screen.getByRole('button', { name: 'Transfer all' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('An earlier transfer from this account is not confirmed yet. Nothing has been sent. Check balances again.')
        expect(lib.sweepAllAssets).not.toHaveBeenCalled()
        answers('waiting')
        await check()
        expect(await screen.findByText(/^An earlier USDC transfer is not confirmed yet/)).toBeInTheDocument()
      })

      describe('with another tab at work on the same account', () => {
        const NAME = `fairwins:legacy-sweep:${LEGACY_ADDR}:137`
        const ready = async (locks) => {
          lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 17n, 1n]))
          await checkBalances(userEvent.setup(), { deps: { locks } })
          await screen.findByText('Network fee limit')
          await userEvent.click(screen.getByRole('button', { name: 'Transfer all' }))
        }

        it('signs nothing while that one is sending, and says so', async () => {
          const locks = webLocks()
          locks.held.add(NAME)
          await ready(locks)
          expect(await screen.findByRole('alert')).toHaveTextContent(
            'Another transfer from this account is under way in this browser, maybe in another tab or window. Nothing has been sent from here. Wait until that one has finished, then check balances again.')
          expect(lib.sweepAllAssets).not.toHaveBeenCalled()
          expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
        })

        it('reads what is remembered only once it has the lock', async () => {
          const locks = webLocks()
          const request = locks.request.bind(locks)
          // The other tab finished between this tap and the lock.
          locks.request = async (...args) => { rememberTransfer(DEST, fact); return request(...args) }
          await ready(locks)
          expect(await screen.findByRole('alert')).toHaveTextContent('An earlier transfer from this account is not confirmed yet. Nothing has been sent.')
          expect(lib.sweepAllAssets).not.toHaveBeenCalled()
        })

        it('holds the lock until its own sweep is over', async () => {
          const locks = webLocks()
          let finish
          lib.sweepAllAssets.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
          await ready(locks)
          expect([...locks.held]).toEqual([NAME])
          await act(async () => finish([]))
          expect(locks.held.size).toBe(0)
        })
      })

      it('says at the uncertain outcome that the browser could not save it', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        const full = vi.spyOn(Object.getPrototypeOf(localStorage), 'setItem').mockImplementation(() => { throw new Error('full') })
        const own = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('full') })
        const hash = '0x' + '5a'.repeat(32)
        await transfer([{ ...open, txHash: hash }])
        expect(await screen.findByText(/could not tell/)).toHaveTextContent(UNSAVED)
        full.mockRestore()
        own.mockRestore()
        forgetTransfers(DEST, [hash]) // kept in the page's memory, which outlives a test
      })

      it('does not say so of one it saved', async () => {
        await transfer([open])
        expect(await screen.findByText(/could not tell/)).not.toHaveTextContent('reload')
        expect(screen.queryByText(/earlier USDC transfer/), 'it is this one, and not an earlier one').not.toBeInTheDocument()
      })

      describe('the way out of one that stays behind', () => {
        const STOP = { name: 'Stop waiting for this transfer' }
        const behind = async (hash) => {
          rememberTransfer(DEST, { ...fact, txHash: hash })
          answers('behind')
          lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 17n, 1n]))
          await checkBalances(userEvent.setup())
          return screen.findByRole('button', STOP)
        }
        const sweepButton = () => screen.getByRole('button', { name: 'Transfer all' })

        it('asks first, and changes nothing when the member keeps waiting', async () => {
          await userEvent.click(await behind('0x' + '61'.repeat(32)))
          const terms = screen.getByRole('group', { name: 'Before you stop waiting' })
          expect(terms).toHaveTextContent(`it goes to ${shortAddr(DEST)}`)
          expect(within(terms).getByRole('list')).toHaveFocus()
          expect(sweepButton()).toBeDisabled()
          await userEvent.click(within(terms).getByRole('button', { name: 'Keep waiting' }))
          expect(sweepButton()).toBeDisabled()
          expect(remembered()[0]).not.toHaveProperty('setAside')
        })

        it('then offers the transfer, keeps the record, and goes on checking it after a reload', async () => {
          const hash = '0x' + '62'.repeat(32)
          await userEvent.click(await behind(hash))
          await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
          expect(screen.getByText(/^You stopped waiting for an earlier USDC transfer/)).toBeInTheDocument()
          expect(sweepButton()).toBeEnabled()
          expect(remembered()).toMatchObject([{ txHash: hash, setAside: true }])
          lib.sweepAllAssets.mockResolvedValue([])
          await userEvent.click(sweepButton())
          expect(lib.sweepAllAssets).toHaveBeenLastCalledWith(expect.objectContaining({ unconfirmed: [expect.objectContaining({ txHash: hash, setAside: true })] }))
          expect(remembered(), 'not forgotten by sending').toHaveLength(1)
          cleanup()
          lib.store.clear()
          await checkBalances(userEvent.setup())
          expect(await screen.findByText(/^You stopped waiting for an earlier USDC transfer/)).toBeInTheDocument()
          expect(screen.queryByRole('button', STOP)).not.toBeInTheDocument()
          answers('waiting')
          await check()
          expect(await screen.findByText(/^An earlier USDC transfer is not confirmed yet/)).toBeInTheDocument()
          expect(sweepButton(), 'it turned up, so it holds up the next one again').toBeDisabled()
        })

        // `sent` holds the nonces the new sweep's transfers went through at.
        it.each([
          ['says so once more', [5, 6], 'sent', 1, 'c5'],
          ['says nothing when one of them took its place', [6, 7], 'sent', 0, 'c6'],
          ['says so beside a result that is not complete', [5], 'failed', 1, 'c7'],
        ])('after a sweep that moved something, %s', async (_what, nonces, last, times, byte) => {
          const hash = '0x' + byte.repeat(32) // its own: a mark outlives a test
          await userEvent.click(await behind(hash))
          await userEvent.click(screen.getByRole('button', { name: 'Stop waiting' }))
          const results = nonces.map((nonce) => ({ asset: COIN, status: 'sent', txHash: `0x${String(nonce).repeat(64)}`, nonce }))
          if (last === 'failed') results.push({ asset: USDC, status: 'failed', reason: 'failed' })
          lib.sweepAllAssets.mockImplementation(async ({ onSigned, onProgress }) => {
            for (const o of results) { if (o.txHash) onSigned(o); onProgress(o) }
            return results
          })
          await userEvent.click(sweepButton())
          if (last === 'sent') await screen.findByText('✓ Funds moved to your smart account.')
          else await screen.findByText(/^Not everything was moved/)
          const said = screen.queryAllByText(/^You stopped waiting for an earlier USDC transfer\. It can still go through/)
          expect(said).toHaveLength(times)
          if (times) expect(said[0]).toHaveTextContent(`it goes to ${shortAddr(DEST)}.`)
        })

        it.each(['waiting', 'unread', 'missing'])('is not offered while it is %s', async (state) => {
          rememberTransfer(DEST, { ...fact, txHash: '0x' + '63'.repeat(32) })
          answers(state)
          lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 17n, 1n]))
          await checkBalances(userEvent.setup())
          await screen.findByText(/earlier USDC transfer/)
          expect(screen.queryByRole('button', STOP)).not.toBeInTheDocument()
        })

        it('has no accessibility violations while it asks', async () => {
          await userEvent.click(await behind('0x' + '64'.repeat(32)))
          expect(await axe(document.body)).toHaveNoViolations()
        })
      })

      it('says nothing of an earlier transfer when funds moved and none was set aside', async () => {
        await transfer([{ ...open, status: 'sent' }])
        await screen.findByText('✓ Funds moved to your smart account.')
        expect(screen.queryByText(/earlier USDC transfer/)).not.toBeInTheDocument()
      })

      it('says nothing when the store is damaged', async () => {
        localStorage.setItem(`fw_user_${DEST}_${STORE_KEY}`, '{"transfers":[{"txHash":"0x1"},null,7]}')
        lib.quoteAllAssets.mockResolvedValue(quoteOf(['MATIC', 10n ** 17n, 1n]))
        await checkBalances(userEvent.setup())
        await screen.findByText('Network fee limit')
        expect(lib.checkUnconfirmed).not.toHaveBeenCalled()
        expect(screen.queryByText(/earlier/)).not.toBeInTheDocument()
      })
    })

    it('says an uncertain asset is uncertain, not that it moved or stayed', async () => {
      await transfer([{ asset: USDC, status: 'uncertain', error: 'could not tell' }, { asset: COIN, status: 'failed', reason: 'failed' }])
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /^We could not confirm whether USDC moved\. Not moved: MATIC \(the transfer did not go through\)\.$/,
      )
      expect(succeeded()).toBe(false)
    })
  })

  it.each([
    ['the coin alone', [['MATIC', 5n, 9n, 'below-fee']], 'MATIC, so it will not be moved.'],
    ['a token and the coin', [['USDC', 5n, 9n, 'below-fee'], ['MATIC', 5n, 9n, 'below-fee']], 'USDC, MATIC, so they will not be moved.'],
  ])('offers no transfer, and says why, when the coin cannot pay for %s', async (_what, rows, ending) => {
    lib.quoteAllAssets.mockResolvedValue(quoteOf(...rows))
    await checkBalances(userEvent.setup())
    expect(await screen.findByText(`This account has too little MATIC to pay the network fee for ${ending}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
  })

  it('offers no transfer when one asset has no fee and the coin cannot pay for the other', async () => {
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5n, null], ['MATIC', 5n, 9n, 'below-fee']))
    await checkBalances(userEvent.setup())
    expect(await screen.findByText(/worked out for USDC/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeDisabled()
  })

  it('still offers the transfer when a token can go and the coin cannot', async () => {
    lib.quoteAllAssets.mockResolvedValue(quoteOf(['USDC', 5n, 4n], ['MATIC', 5n, 5n, 'below-fee']))
    await checkBalances(userEvent.setup())
    expect(await screen.findByText('This account may have too little MATIC to pay the network fee for MATIC, so it may not be moved.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transfer all' })).toBeEnabled()
  })

  it('unlocks a stored key before moving funds', async () => {
    lib.store.set(LEGACY_ADDR.toLowerCase(), { kind: 'mnemonic', address: LEGACY_ADDR, importedAt: 42, ct: 'x' })
    lib.decryptLegacySecret.mockResolvedValue('word list secret')
    lib.quoteAllAssets.mockResolvedValue({ from: LEGACY_ADDR, holdings: [], unread: [], nativeGasReserve: 1n, hasNative: false })
    const user = userEvent.setup()
    renderPanel()

    const item = screen.getByRole('listitem')
    expect(within(item).getByText(/word list/i)).toBeInTheDocument()
    await user.click(within(item).getByRole('button', { name: 'Move funds' }))
    await user.type(screen.getByLabelText('Passphrase'), 'unlockme1')
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await waitFor(() => expect(lib.decryptLegacySecret).toHaveBeenCalled())
    expect(await screen.findByLabelText('Destination smart account')).toBeInTheDocument()
  })

  it('removes a stored key only after the confirmation sheet is confirmed', async () => {
    lib.store.set(LEGACY_ADDR.toLowerCase(), { kind: 'privateKey', address: LEGACY_ADDR, importedAt: 42, ct: 'x' })
    const user = userEvent.setup()
    renderPanel()
    expect(screen.getByRole('listitem')).toBeInTheDocument()

    // Backing out of the confirmation keeps the key.
    await user.click(screen.getByRole('button', { name: /Remove stored key/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /keep it/i }))
    expect(screen.getByRole('listitem')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Remove stored key/i }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /remove key/i }))
    await waitFor(() => expect(screen.queryByRole('listitem')).not.toBeInTheDocument())
  })

  it('has no accessibility violations on the entry and SAVED screens', async () => {
    const user = userEvent.setup()
    lib.encryptLegacySecret.mockResolvedValue({ v: 1, address: LEGACY_ADDR, importedAt: 1, ct: 'x' })
    const { container } = renderPanel()
    expect(await axe(container)).toHaveNoViolations()
    await importToSaved(user)
    expect(await axe(container)).toHaveNoViolations()
  })

  it('surfaces a decryption failure on unlock', async () => {
    lib.store.set(LEGACY_ADDR.toLowerCase(), { kind: 'privateKey', address: LEGACY_ADDR, importedAt: 42, ct: 'x' })
    lib.decryptLegacySecret.mockRejectedValue(new Error('That passphrase did not unlock this key.'))
    const user = userEvent.setup()
    renderPanel()
    await user.click(screen.getByRole('button', { name: 'Move funds' }))
    await user.type(screen.getByLabelText('Passphrase'), 'wrongpass1')
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/did not unlock/i)
  })
})
