/**
 * Native passkey ceremony bridge (spec 102 R3/R3a,
 * contracts/native-runtime-seams.md §2).
 *
 * A `navigator.credentials`-shaped adapter over `@capgo/capacitor-passkey`,
 * consumed by `lib/passkey/credentials.js` through its existing
 * `deps.credentials` seam — everything above that file (PRF-derived keys,
 * smart account, signing) cannot tell which rail ran.
 *
 * What this adapter absorbs, each found by running the plugin's own serializer or
 * by reading its Swift and Java sources (test/native/passkeyBridge.test.js drives
 * the first and pins the second):
 *
 *  1. The plugin takes WebAuthn-JSON and serializes with `JSON.stringify`, which turns
 *     a `Uint8Array` into `{"0":1,…}`. EVERY binary field goes over as base64url:
 *     challenge, user.id, credential ids and extension inputs (the PRF salt).
 *
 *  2. The plugin tells `get` from `create` by `'mediation' in options`, so `get` always
 *     carries the key. Without it every sign-in threw inside the serializer.
 *
 *  3. THE RELYING PARTY IS THE TENANT'S WEB DOMAIN, set here and nowhere above. The shell
 *     itself runs at `capacitor://localhost` (iOS) or `https://localhost` (Android), and
 *     callers that fall back to `location.hostname` (viem does) arrive with `localhost`.
 *     Both platforms refuse any other domain than the one the app is associated with.
 *
 *  4. Responses are WebAuthn-JSON; the credential layer reads WebAuthn-API shapes. iOS
 *     sends NO public key, only the attestation object, so the key is read from there on
 *     both platforms. A key reported beside it counts only when the object cannot be read.
 *
 *  5. Failures arrive as a Capacitor exception whose DOM name is in `code`/`data.name`,
 *     never in `name`.
 *
 * NOT ABSORBED: the plugin's iOS side has no PRF at all. It drops the extension input and
 * always answers with empty extension results, so encryption keys cannot be derived there.
 * An absent PRF result stays absent; `PASSKEY_PRF` in runtime.js is what says so to the member.
 */
import { tenantWebDomain } from '../../config/tenant'
import { nativeCapability, NATIVE_CAPABILITIES } from './runtime'

function base64urlToBytes(value) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return bytes
}

function bytesToBase64url(bytes) {
  let raw = ''
  for (const b of bytes) raw += String.fromCharCode(b)
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// Views are read through their own window, never the whole buffer behind them.
function binaryBytes(value) {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]' ? new Uint8Array(value) : null
}

/** Deep-copy WebAuthn options with every binary leaf encoded base64url (WebAuthn JSON). */
export function encodeBinaries(value) {
  if (value === undefined || value === null) return value
  const bytes = binaryBytes(value)
  if (bytes) return bytesToBase64url(bytes)
  if (Array.isArray(value)) return value.map(encodeBinaries)
  if (typeof value === 'object') {
    const out = {}
    for (const [key, entry] of Object.entries(value)) out[key] = encodeBinaries(entry)
    return out
  }
  return value
}

/** Decode the PRF leaves of clientExtensionResults back to buffers. */
export function decodePrfResults(clientExtensionResults) {
  if (!clientExtensionResults || typeof clientExtensionResults !== 'object') return {}
  const out = { ...clientExtensionResults }
  const prf = out.prf
  if (prf && typeof prf === 'object') {
    const results = prf.results && typeof prf.results === 'object' ? { ...prf.results } : undefined
    if (results) {
      for (const slot of ['first', 'second']) {
        if (typeof results[slot] === 'string') results[slot] = base64urlToBytes(results[slot]).buffer
      }
    }
    out.prf = { ...prf, ...(results ? { results } : {}) }
  }
  return out
}

/** Read one CBOR item (the subset an attestation object uses). Returns [value, next offset].
 *  A length or count that the remaining bytes cannot hold is refused. */
function readCbor(bytes, at) {
  const major = bytes[at] >> 5
  let length = bytes[at] & 0x1f
  let pos = at + 1
  if (length >= 24) {
    const width = { 24: 1, 25: 2, 26: 4 }[length]
    if (!width) throw new Error('unsupported CBOR length')
    length = 0
    for (let i = 0; i < width; i += 1) length = length * 256 + bytes[pos + i]
    pos += width
  }
  if (major >= 2 && major <= 5 && !(length <= bytes.length - pos)) throw new Error('CBOR length out of range')
  if (major === 0) return [length, pos]
  if (major === 1) return [-1 - length, pos]
  if (major === 2 || major === 3) {
    const raw = bytes.slice(pos, pos + length)
    return [major === 2 ? raw : new TextDecoder().decode(raw), pos + length]
  }
  if (major === 4 || major === 5) {
    const items = []
    for (let i = 0; i < length * (major === 5 ? 2 : 1); i += 1) {
      const [item, next] = readCbor(bytes, pos)
      items.push(item)
      pos = next
    }
    if (major === 4) return [items, pos]
    return [new Map(items.flatMap((key, i) => (i % 2 ? [] : [[key, items[i + 1]]]))), pos]
  }
  if (major === 7) return [undefined, pos] // simple value: nothing here depends on one
  throw new Error('unsupported CBOR type')
}

// DER for SubjectPublicKeyInfo { ecPublicKey, prime256v1, BIT STRING } up to the 0x04 point.
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
  0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
])

/**
 * What the authenticator itself attested: `{ authenticatorData, spki }`. Strict, because the
 * member's account address is derived from this key. `spki: null` means it was read and is not
 * an ES256 key belonging to `credentialId`: nothing may stand in for it, and the ceremony above
 * refuses. `spki: undefined` means the object could not be read at all.
 */
function readAttestation(attestationObject, credentialId) {
  let authData
  try {
    authData = readCbor(attestationObject, 0)[0].get('authData')
    if (!(authData?.length > 55) || !(authData[32] & 0x40)) return { authenticatorData: authData ?? null, spki: null }
    const idEnd = 55 + authData[53] * 256 + authData[54]
    if (bytesToBase64url(authData.slice(55, idEnd)) !== bytesToBase64url(base64urlToBytes(credentialId))) return { authenticatorData: authData, spki: null }
    const [cose] = readCbor(authData, idEnd)
    const [x, y] = [cose.get(-2), cose.get(-3)]
    // COSE: 1 = kty (2 EC2), 3 = alg (-7 ES256), -1 = curve (1 P-256)
    const es256 = cose.get(1) === 2 && cose.get(3) === -7 && cose.get(-1) === 1 && x?.length === 32 && y?.length === 32
    return { authenticatorData: authData, spki: es256 ? Uint8Array.from([...P256_SPKI_PREFIX, 0x04, ...x, ...y]) : null }
  } catch {
    return { authenticatorData: authData ?? null }
  }
}

function decodeResponse(json, credentialId) {
  const base = { clientDataJSON: base64urlToBytes(json.clientDataJSON).buffer }
  if ('attestationObject' in json) {
    const attestationObject = base64urlToBytes(json.attestationObject)
    const attested = readAttestation(attestationObject, credentialId)
    const reported = (value) => (value ? base64urlToBytes(value).buffer : null)
    return {
      ...base,
      attestationObject: attestationObject.buffer,
      getPublicKey: () => (attested.spki === undefined ? reported(json.publicKey) : (attested.spki?.buffer ?? null)),
      getPublicKeyAlgorithm: () => json.publicKeyAlgorithm ?? -7,
      getTransports: () => (json.transports ? [...json.transports] : []),
      getAuthenticatorData: () => attested.authenticatorData?.buffer ?? reported(json.authenticatorData),
    }
  }
  return {
    ...base,
    authenticatorData: base64urlToBytes(json.authenticatorData).buffer,
    signature: base64urlToBytes(json.signature).buffer,
    userHandle: json.userHandle ? base64urlToBytes(json.userHandle).buffer : null,
  }
}

/** WebAuthn-JSON credential -> the PublicKeyCredential shape the layer reads. */
export function credentialFromJson(json) {
  const extensions = decodePrfResults(json.clientExtensionResults)
  return {
    type: 'public-key',
    id: json.id,
    rawId: base64urlToBytes(json.rawId ?? json.id).buffer,
    authenticatorAttachment: json.authenticatorAttachment ?? null,
    response: decodeResponse(json.response, json.rawId ?? json.id),
    getClientExtensionResults: () => extensions,
  }
}

const IOS_CANCELLED = 1001 // ASAuthorizationError.canceled
// The whole sentence, not the word: "temporarily blocked due to too many canceled prompts" is a
// failure the member has to read.
const ANDROID_CANCELLED = /^(?:(?:activity is )?cancell?ed by (?:the )?user|user cancell?ed the selector)\.?$/i

/**
 * Give a bridge failure the DOM name the credential layer maps.
 *
 * Two of the plugin's own names are corrected, because "cancelled" is the one outcome the
 * sign-in surface shows NOTHING for:
 *  - iOS files `.failed` and `.notHandled` under NotAllowedError together with `.canceled`.
 *    An app that is not associated with the domain fails that way, and would read as a member
 *    who said no. Only Apple's own cancel code is a cancellation.
 *  - Android files a dismissed sheet under UnknownError, with only the text to tell it by.
 *    Text that does not match keeps its message and is shown.
 */
function bridgeError(err) {
  const reported = err?.data?.name ?? err?.code
  if (typeof reported !== 'string') return err
  const message = err.message || reported
  const iosCode = err.data?.native?.code
  let name = reported
  if (reported === 'NotAllowedError' && iosCode !== undefined && iosCode !== IOS_CANCELLED) name = 'NotSupportedError'
  if (reported === 'UnknownError' && ANDROID_CANCELLED.test(message.trim())) name = 'NotAllowedError'
  return Object.assign(new Error(message, { cause: err }), { name })
}

/**
 * Whether this build can run a passkey ceremony at all: the plugin is there AND the tenant's
 * web domain is known. With no domain there is no relying party to name, and asking anyway
 * would make a passkey no other surface of this tenant can ever use.
 */
export function nativePasskeyCapability() {
  const capability = nativeCapability(NATIVE_CAPABILITIES.PASSKEY_CEREMONY)
  if (capability.state !== 'available' || tenantWebDomain()) return capability
  return { state: 'unavailable', reason: 'This app build does not name the web address its passkeys belong to.' }
}

/**
 * The credentials-shaped adapter. `loadPlugin` is injectable for tests; the
 * default lazy-imports the plugin so the web bundle never pays for it.
 */
export function nativeCredentialManager({
  loadPlugin = () => import('@capgo/capacitor-passkey').then((m) => m.CapacitorPasskey),
} = {}) {
  async function run(method, buildOptions) {
    const { state, reason } = nativePasskeyCapability()
    if (state !== 'available') throw Object.assign(new Error(reason), { name: 'NotSupportedError' })
    const rpId = tenantWebDomain()
    const plugin = await loadPlugin()
    try {
      return credentialFromJson(await plugin[method](buildOptions(rpId)))
    } catch (err) {
      throw bridgeError(err)
    }
  }
  return {
    create: ({ publicKey }) =>
      run('createCredential', (id) => ({
        publicKey: encodeBinaries({ ...publicKey, rp: { ...publicKey.rp, id } }),
      })),
    get: ({ publicKey, mediation = 'optional' }) =>
      run('getCredential', (rpId) => ({ mediation, publicKey: encodeBinaries({ ...publicKey, rpId }) })),
  }
}
