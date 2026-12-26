import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { WalletContext } from '../contexts/WalletContext'
import {
  CODE_VAULT_SIGN_MESSAGE,
  deriveVaultKey,
  deriveVaultKeyFromSeed,
  addEntry,
  readEntries,
  removeEntry,
  hasVault,
  hasLockedEntries,
} from '../lib/openChallenge/codeVault'
import { resolveSavedSeeds } from '../lib/passkey/encryption'
import { onSavedKeysChange, withSteadySeed } from '../lib/passkey/seedChange'
import { readSession } from '../connectors/passkey'
import { passkeyKeyGap } from '../lib/native/runtime'

/**
 * Recover-an-open-challenge-code vault (feature 024 follow-up).
 *
 * Keeps a wallet-encrypted, device-local backup of the four-word codes a creator generates, so a forgotten
 * code can be recovered later (FairWins never stores the code server-side). Unlocking prompts a single
 * wallet signature; the derived key is cached for the component's lifetime so repeated reads/saves don't
 * re-prompt. Reads WalletContext directly (not the throwing useWallet) so the maker form still renders in
 * environments without a wallet provider — there it simply reports `canUse: false`.
 */
export function useOpenChallengeCodeVault() {
  const ctx = useContext(WalletContext)
  const account = ctx?.account || null
  const signer = ctx?.signer || null
  const chainId = ctx?.chainId ?? null
  const loginMethod = ctx?.loginMethod || null
  const keyRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [someLocked, setSomeLocked] = useState(false)
  useEffect(() => onSavedKeysChange(() => { keyRef.current = null }), [])

  // Derive (and cache) the vault key with one ceremony the first time, login-method agnostic:
  //  - classic wallet: a signature over the fixed unlock message;
  //  - passkey account: one WebAuthn PRF ceremony → the account's master seed.
  // Both are deterministic per account, so the same account always unlocks the same on-device vault.
  const getKey = useCallback(async () => {
    // Cached per account: another account's key would seal these codes where neither can open them.
    if (keyRef.current?.account === account) return keyRef.current
    let key
    // Codes locked with another key saved here still open. New ones are locked with `key`.
    let others = []
    if (loginMethod === 'passkey') {
      if (!account) throw new Error('Connect your account to use code backups.')
      const credentialId = readSession()?.credentialId
      const seeds = await withSteadySeed(() => resolveSavedSeeds({ account, credentialId }))
      key = deriveVaultKeyFromSeed(seeds.seed)
      others = seeds.others.map(deriveVaultKeyFromSeed)
    } else {
      if (!signer) throw new Error('Connect your wallet to use code backups.')
      const sig = await signer.signMessage(CODE_VAULT_SIGN_MESSAGE)
      key = deriveVaultKey(sig)
    }
    keyRef.current = { account, key, others }
    return keyRef.current
  }, [loginMethod, account, signer])

  // Save (or refresh) one code backup. `entry` carries the code + light metadata for the recovery list.
  const saveCode = useCallback(async (entry) => {
    if (!account) throw new Error('Connect your wallet to save a backup.')
    setBusy(true)
    try {
      const { key, others } = await getKey()
      addEntry(account, key, { chainId, ...entry }, others)
    } finally {
      setBusy(false)
    }
  }, [account, chainId, getKey])

  // Decrypt and return the saved codes (newest first).
  const recoverCodes = useCallback(async () => {
    if (!account) throw new Error('Connect your wallet to recover codes.')
    setBusy(true)
    try {
      const { key, others } = await getKey()
      setSomeLocked(hasLockedEntries(account, key, others))
      return readEntries(account, key, others)
    } finally {
      setBusy(false)
    }
  }, [account, getKey])

  // Forget one saved code.
  const forgetCode = useCallback(async (code) => {
    if (!account) return []
    const { key, others } = await getKey()
    return removeEntry(account, key, code, others)
  }, [account, getKey])

  return {
    canUse: Boolean(account),
    /** The vault's key would come from a passkey, and this app build cannot ask one (spec 102). */
    passkeyGap: passkeyKeyGap(loginMethod),
    hasBackup: account ? hasVault(account) : false,
    busy,
    /** After `recoverCodes`: some codes here are locked with a key this browser cannot open. */
    someLocked,
    saveCode,
    recoverCodes,
    forgetCode,
  }
}

export default useOpenChallengeCodeVault
