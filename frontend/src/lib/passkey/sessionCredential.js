import { readSession } from '../../connectors/passkey'
import { knownCredentials } from './credentials'

/**
 * The passkey this session signed in with, and whether it can derive keys. `prfCapable` is
 * `undefined` on a browser that did not create the passkey: nobody has asked it yet, so callers
 * TRY. Only an explicit `false` means it cannot.
 */
export function sessionCredential(address) {
  const mine = knownCredentials().filter((c) => c.address?.toLowerCase() === address?.toLowerCase())
  const credentialId = readSession()?.credentialId ?? mine[0]?.credentialId ?? null
  return { credentialId, prfCapable: mine.find((c) => c.credentialId === credentialId)?.prfCapable }
}
