/**
 * A native shell for tests: the REAL `@capgo/capacitor-passkey` JS, on the REAL Capacitor bridge
 * script both shells inject, in front of a stand-in for the Swift/Java side.
 *
 * Only the last step is written here, and it is written from the plugin's sources
 * (CapacitorPasskeyPlugin.swift / .java, whose digests passkeyBridge.test.js pins). It decodes
 * the request the way those do, and answers with the fields those send. It holds a real P-256
 * key, so an answer either verifies or it does not.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'

const require = createRequire(import.meta.url)
export const PLUGIN_DIR = dirname(require.resolve('@capgo/capacitor-passkey/package.json'))
const BRIDGE_JS = readFileSync(
  join(dirname(require.resolve('@capacitor/android/package.json')), 'capacitor/src/main/assets/native-bridge.js'),
  'utf8'
)

const utf8 = (text) => new TextEncoder().encode(text)
const concat = (...parts) => Uint8Array.from(parts.flatMap((part) => [...part]))
export const b64u = (bytes) => Buffer.from(bytes).toString('base64url')

/** `CapacitorPasskey.decodeBase64URL`, and what JSONDecoder does to a field declared `String`. */
function decodeField(value, field) {
  if (typeof value !== 'string') throw new Error(`${field}: expected String, got ${JSON.stringify(value)}`)
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(`${field}: invalid base64url`)
  return new Uint8Array(Buffer.from(value, 'base64url'))
}

export class Reject extends Error {
  constructor(name, message, native) {
    super(message)
    this.payload = { message, code: name, data: { ...(native ? { native } : {}), name } }
  }
}

/** One passkey provider holding the passkeys made through it. */
export function passkeyProvider({ associatedDomain }) {
  const secret = p256.utils.randomSecretKey()
  const point = p256.getPublicKey(secret, false)
  const credentialId = crypto.getRandomValues(new Uint8Array(20))
  let userId = utf8('member')

  const checkDomain = (rpId, platform) => {
    if (rpId === associatedDomain) return
    if (platform === 'ios') {
      throw new Reject('NotAllowedError', `Application is not associated with domain ${rpId}`, {
        platform: 'ios', code: 1004, domain: 'com.apple.AuthenticationServices.AuthorizationError',
      })
    }
    throw new Reject('SecurityError', 'RP ID cannot be validated.')
  }
  const clientData = (type, challenge, origin, extra = {}) =>
    utf8(JSON.stringify({ type, challenge: b64u(challenge), origin, ...extra }))
  const authData = (rpId, flags) => concat(sha256(utf8(rpId)), [flags], [0, 0, 0, 0])

  /** Each option is one encoded field, so a test can make exactly one of them wrong. */
  function attestationObject(rpId, { kty = 2, alg = 0x26, crv = 1, flags = 0x5d, x = point.slice(1, 33), missing = 0 } = {}) {
    const cose = concat([0xa5, 1, kty, 3, alg, 0x20, crv, 0x21, 0x58, x.length], x, [0x22, 0x58, 32], point.slice(33))
    const data = concat(authData(rpId, flags), new Uint8Array(16), [0, credentialId.length], credentialId, cose)
    return {
      data,
      object: concat([0xa3, 0x63], utf8('fmt'), [0x64], utf8('none'), [0x67], utf8('attStmt'), [0xa0, 0x68], utf8('authData'), [0x59, data.length >> 8, (data.length & 0xff) + missing], data),
    }
  }

  const originOf = { ios: (call) => call.origin, android: () => 'android:apk-key-hash:dGVzdA' }
  const extraOf = { ios: {}, android: { androidPackageName: 'app.fairwins.member' } }

  return {
    credentialId: b64u(credentialId),
    point,
    attestation: (options) => b64u(attestationObject(associatedDomain, options).object),
    platform: {
      createCredential(call, platform) {
        const request = JSON.parse(call.requestJson)
        const challenge = decodeField(request.challenge, 'challenge')
        userId = decodeField(request.user.id, 'user.id')
        if (typeof request.user.name !== 'string' || typeof request.rp.name !== 'string') throw new Error('name: expected String')
        checkDomain(request.rp.id, platform)
        const { data, object } = attestationObject(request.rp.id)
        const id = b64u(credentialId)
        const response = {
          clientDataJSON: b64u(clientData('webauthn.create', challenge, originOf[platform](call), extraOf[platform])),
          attestationObject: b64u(object),
        }
        const base = { id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform' }
        // iOS: exactly the two response fields, and never an extension result.
        if (platform === 'ios') return { ...base, clientExtensionResults: {}, response }
        return {
          ...base,
          clientExtensionResults: request.extensions?.prf ? { prf: { enabled: true } } : {},
          response: { ...response, authenticatorData: b64u(data), transports: ['internal', 'hybrid'] },
        }
      },
      getCredential(call, platform) {
        const request = JSON.parse(call.requestJson)
        const challenge = decodeField(request.challenge, 'challenge')
        checkDomain(request.rpId, platform)
        const allowed = (request.allowCredentials ?? []).map((c) => b64u(decodeField(c.id, 'allowCredentials.id')))
        if (allowed.length && !allowed.includes(b64u(credentialId))) throw new Reject('NotFoundError', 'No matching passkey was found.')
        const client = clientData('webauthn.get', challenge, originOf[platform](call), extraOf[platform])
        const data = authData(request.rpId, 0x1d)
        const signature = p256.sign(concat(data, sha256(client)), secret, { format: 'der' })
        const id = b64u(credentialId)
        let clientExtensionResults = {}
        if (platform === 'android' && request.extensions?.prf) {
          const salt = decodeField(request.extensions.prf.eval.first, 'prf.eval.first')
          clientExtensionResults = { prf: { results: { first: b64u(sha256(concat(secret, salt))) } } }
        }
        return {
          id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults,
          response: { clientDataJSON: b64u(client), authenticatorData: b64u(data), signature: b64u(signature), userHandle: b64u(userId) },
        }
      },
    },
  }
}

const SHELL_LOCATION = {
  // Capacitor's defaults; frontend/capacitor.config.ts sets no `server` block that changes them.
  ios: { origin: 'capacitor://localhost', protocol: 'capacitor:', hostname: 'localhost' },
  android: { origin: 'https://localhost', protocol: 'https:', hostname: 'localhost' },
}

// @capacitor/core keeps the `Capacitor` object it finds when it is first imported, so there is one,
// and it forwards to whichever shell is running.
let shell = null
globalThis.Capacitor = {
  PluginHeaders: [
    {
      name: 'CapacitorPasskey',
      methods: ['createCredential', 'getCredential', 'getConfiguration', 'isSupported'].map((name) => ({ name, rtype: 'promise' })),
    },
  ],
  nativePromise: (...args) => shell.nativePromise(...args),
}

/** Start a shell. `handlers` answer plugin calls; `calls` records what crossed the bridge. */
export function startShell(platform, handlers, vi) {
  const calls = []
  const quiet = Object.fromEntries(['debug', 'error', 'info', 'log', 'trace', 'warn'].map((level) => [level, () => {}]))
  // The bridge script patches the window it is given, so it gets its own.
  const win = {
    console: quiet, document: globalThis.document, XMLHttpRequest: globalThis.XMLHttpRequest, location: SHELL_LOCATION[platform],
  }
  const receive = (message) => {
    // The Android side gets a JSON string; WebKit clones the object. Neither carries a function.
    const { callbackId, pluginId, methodName, options } = typeof message === 'string' ? JSON.parse(message) : structuredClone(message)
    if (pluginId !== 'CapacitorPasskey') return
    calls.push({ methodName, options })
    let reply
    try {
      reply = { success: true, data: JSON.parse(JSON.stringify(handlers[methodName](options, platform))) }
    } catch (err) {
      reply = { success: false, error: err.payload ?? { message: err.message, code: 'UnknownError', data: { name: 'UnknownError' } } }
    }
    queueMicrotask(() => win.Capacitor.fromNative({ save: false, callbackId, pluginId, methodName, ...reply }))
  }
  const channel = platform === 'android'
    ? { androidBridge: { postMessage: receive } }
    : { webkit: { messageHandlers: { bridge: { postMessage: receive } } } }
  Object.assign(win, channel)
  new Function('globalThis', 'window', BRIDGE_JS)(win, win)
  shell = win.Capacitor
  for (const [key, value] of Object.entries(channel)) vi.stubGlobal(key, value)
  vi.stubGlobal('location', SHELL_LOCATION[platform])
  return { calls }
}
