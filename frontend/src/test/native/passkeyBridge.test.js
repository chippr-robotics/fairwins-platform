import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Spec 102 contract §2. The ceremonies run through the plugin's REAL JavaScript and Capacitor's
// REAL bridge script (support/shellBridge.js). An earlier version of this file used a fake plugin
// that accepted any object, and sign-up and sign-in were broken on both platforms underneath it.

const domainRef = vi.hoisted(() => ({ override: undefined }))
vi.mock('../../config/tenant', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    tenantWebDomain: () => (domainRef.override === undefined ? actual.tenantWebDomain() : domainRef.override),
  }
})
vi.mock('../../config/networks', async (importOriginal) => {
  const actual = await importOriginal()
  const passkeys = { capabilities: { passkeyAccounts: true }, passkey: { bundlerUrls: ['https://bundler.invalid'] } }
  return { ...actual, getNetwork: (id) => (id === 137 ? { ...actual.getNetwork(id), ...passkeys } : actual.getNetwork(id)) }
})

// Before the plugin: it puts the bridge in place that @capacitor/core picks up on import.
import { b64u, passkeyProvider, PLUGIN_DIR, Reject, startShell } from './support/shellBridge'
import { CapacitorPasskey } from '@capgo/capacitor-passkey'
import { loadTenantDomain } from '../../../../scripts/native/sync-native-config.js'
import { tenantWebDomain } from '../../config/tenant'
import { credentialFromJson, encodeBinaries } from '../../lib/native/nativeCredentials'
import { __resetRuntimeForTests } from '../../lib/native/runtime'
import {
  AuthenticatorUnavailable,
  CeremonyCancelled,
  createCredential,
  detectCapability,
  getAssertion,
} from '../../lib/passkey/credentials'
import { recoverCandidateKeys } from '../../lib/passkey/crossDevice'
import { buildAccount } from '../../lib/passkey/smartAccount'

const DOMAIN = loadTenantDomain('fairwins')
const REPO = resolve(__dirname, '../../../..')
const PLATFORMS = ['ios', 'android']

const hex = (bytes) => `0x${Buffer.from(bytes).toString('hex')}`
const requestOf = (call) => JSON.parse(call.options.requestJson)
const challenge = new Uint8Array(32).fill(3)

function start(platform, handlers) {
  const provider = passkeyProvider({ associatedDomain: DOMAIN })
  const { calls } = startShell(platform, { ...provider.platform, ...handlers }, vi)
  __resetRuntimeForTests()
  return { provider, calls }
}
const failing = (error) => ({
  getCredential: () => { throw error },
  createCredential: () => { throw error },
})

beforeEach(() => {
  domainRef.override = undefined
  __resetRuntimeForTests()
})
afterEach(() => {
  vi.unstubAllGlobals()
  __resetRuntimeForTests()
})

describe.each(PLATFORMS)('passkeys in the %s shell, through the real plugin', (platform) => {
  it('signs up: the request is readable by the platform and the key is the one it made', async () => {
    const { provider, calls } = start(platform)
    const entry = await createCredential({ label: 'Phone' })

    expect(entry.credentialId).toBe(provider.credentialId)
    expect(entry.publicKey).toEqual({ x: hex(provider.point.slice(1, 33)), y: hex(provider.point.slice(33)) })
    const request = requestOf(calls[0])
    expect(request.rp).toEqual({ name: 'FairWins', id: DOMAIN })
    expect(request.user.id).toBe(entry.userId)
    expect(request.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(request.authenticatorSelection).toEqual({ residentKey: 'required', userVerification: 'required' })
    expect(request.pubKeyCredParams).toEqual([{ type: 'public-key', alg: -7 }])
    expect(request.extensions.prf.eval.first).toBe(b64u(new Uint8Array(32)))
  })

  it('signs in: pinned to the credential, over our challenge, with a signature that verifies', async () => {
    const { provider, calls } = start(platform)
    const { credentialId, userId } = await createCredential()
    const assertion = await getAssertion({ challenge, credentialId })

    expect(requestOf(calls[1])).toMatchObject({
      rpId: DOMAIN,
      challenge: b64u(challenge),
      userVerification: 'required',
      allowCredentials: [{ type: 'public-key', id: credentialId }],
    })
    expect(assertion.credentialId).toBe(credentialId)
    expect(assertion.userHandle).toBe(userId)
    expect(recoverCandidateKeys(assertion)).toContain(hex(provider.point.slice(1)))
    // WebAuthn.sol compares these two substrings and never reads the origin, which differs per platform.
    const clientData = new TextDecoder().decode(assertion.clientDataJSON)
    expect(clientData).toContain('"type":"webauthn.get"')
    expect(clientData).toContain(`"challenge":"${b64u(challenge)}"`)
    expect(JSON.parse(clientData).origin).toBe(platform === 'ios' ? `https://${DOMAIN}` : 'android:apk-key-hash:dGVzdA')
  })

  it('signs in with no passkey named', async () => {
    const { provider, calls } = start(platform)
    const assertion = await getAssertion({ challenge, discoverable: true })
    expect(assertion.credentialId).toBe(provider.credentialId)
    expect(requestOf(calls[0])).not.toHaveProperty('allowCredentials')
  })

  it('signs a transaction through the same bridge, though viem names the shell’s own host', async () => {
    const { calls } = start(platform)
    const credential = await createCredential()
    const { account } = await buildAccount({
      chainId: 137, credential, accountAddress: `0x${'11'.repeat(20)}`,
      deps: { publicClient: { chain: { id: 137 }, request: async () => '0x01' } }, // eth_getCode: deployed
    })
    const signature = await account.sign({ hash: `0x${'22'.repeat(32)}` })

    expect(calls[1].methodName).toBe('getCredential')
    expect(requestOf(calls[1])).toMatchObject({ rpId: DOMAIN, allowCredentials: [{ id: credential.credentialId }] })
    expect(signature).toContain(Buffer.from('"type":"webauthn.get"').toString('hex'))
  })

  it('refuses before asking the platform when the build names no usable domain', async () => {
    domainRef.override = null
    const { calls } = start(platform)
    const capability = await detectCapability()
    expect(capability).toEqual({ available: false, reason: expect.stringMatching(/web address/) })
    await expect(getAssertion({ challenge })).rejects.toBeInstanceOf(AuthenticatorUnavailable)
    await expect(createCredential()).rejects.toBeInstanceOf(AuthenticatorUnavailable)
    expect(calls).toEqual([])
  })

  it('refuses with the seam’s reason when the plugin did not load', async () => {
    const { calls } = start(platform)
    const headers = globalThis.Capacitor.PluginHeaders
    globalThis.Capacitor.PluginHeaders = []
    try {
      expect((await detectCapability()).reason).toMatch(/passkey/i)
      await expect(getAssertion({ challenge })).rejects.toBeInstanceOf(AuthenticatorUnavailable)
    } finally {
      globalThis.Capacitor.PluginHeaders = headers
    }
    expect(calls).toEqual([])
  })
})

describe('PRF', () => {
  const prfSalt = new Uint8Array(32).fill(6)

  it('android: the salt goes out intact and the output comes back as bytes', async () => {
    const { calls } = start('android')
    const { credentialId, prfCapable } = await createCredential()
    expect(prfCapable).toBe(true)
    const { prfOutput } = await getAssertion({ challenge, credentialId, prfSalt })
    expect(requestOf(calls[1]).extensions.prf.eval.first).toBe(b64u(prfSalt))
    expect(prfOutput).toBeInstanceOf(Uint8Array)
    expect(prfOutput).toHaveLength(32)
  })

  it('ios: the plugin answers none, and none is reported rather than invented', async () => {
    start('ios')
    const { credentialId, prfCapable } = await createCredential()
    // Not `false`: the passkey was never asked, and that is what would be stored about it.
    expect(prfCapable).toBeUndefined()
    expect((await getAssertion({ challenge, credentialId, prfSalt })).prfOutput).toBeUndefined()
  })
})

describe('what a failed ceremony is called', () => {
  const ios = (code, message) => new Reject('NotAllowedError', message, { platform: 'ios', code, domain: 'x' })

  it.each([
    ['ios', ios(1001, 'The operation couldn’t be completed.')],
    ['android', new Reject('UnknownError', 'activity is cancelled by the user.')],
    ['android', new Reject('UnknownError', 'User cancelled the selector')],
    ['android', new Reject('NotAllowedError', 'The operation was not allowed.')],
  ])('%s: a dismissed sheet is a cancellation', async (platform, error) => {
    start(platform, failing(error))
    await expect(getAssertion({ challenge })).rejects.toBeInstanceOf(CeremonyCancelled)
    await expect(createCredential()).rejects.toBeInstanceOf(CeremonyCancelled)
  })

  it.each([
    ['ios', ios(1004, 'Application is not associated with domain')],
    ['android', new Reject('SecurityError', 'RP ID cannot be validated.')],
    ['android', new Reject('NotSupportedError', 'Credential Manager is not available on this device.')],
  ])('%s: a build the platform refuses says so, and is not a cancellation', async (platform, error) => {
    start(platform, failing(error))
    const failure = await getAssertion({ challenge }).catch((err) => err)
    expect(failure).toBeInstanceOf(AuthenticatorUnavailable)
    expect(failure.message).toContain(error.message)
  })

  it.each([
    ['NotFoundError', 'No matching passkey was found.'],
    ['UnknownError', 'Something else.'],
    ['UnknownError', 'Caller has been temporarily blocked due to too many canceled sign-in prompts.'],
    ['UnknownError', 'Blocked: the last request was cancelled by the user.'],
    ['UnknownError', 'User cancelled the selector too many times.'],
  ])('android: %s keeps the platform’s own words (%s)', async (name, message) => {
    start('android', failing(new Reject(name, message)))
    await expect(getAssertion({ challenge })).rejects.toMatchObject({ name, message })
  })
})

describe('the new account’s key', () => {
  it('is refused when the attestation is for another credential, or is cut short', async () => {
    const { provider } = start('ios')
    const json = provider.platform.createCredential(
      { requestJson: JSON.stringify({ challenge: 'AAAA', user: { id: 'AAAA', name: 'a' }, rp: { id: DOMAIN, name: 'F' } }), origin: 'x' },
      'ios'
    )
    expect(credentialFromJson(json).response.getPublicKey().byteLength).toBe(91)

    const other = b64u(new Uint8Array(20))
    expect(credentialFromJson({ ...json, rawId: other }).response.getPublicKey()).toBeNull()
    const cut = { ...json.response, attestationObject: json.response.attestationObject.slice(0, -20) }
    expect(credentialFromJson({ ...json, response: cut }).response.getPublicKey()).toBeNull()

    start('ios', { createCredential: () => ({ ...json, response: cut }) })
    await expect(createCredential()).rejects.toBeInstanceOf(AuthenticatorUnavailable)
  })

  it.each([
    ['another algorithm', { alg: 0x27 }],
    ['another key type', { kty: 1 }],
    ['another curve', { crv: 2 }],
    ['no attested data', { flags: 0x1d }],
    ['a short coordinate', { x: new Uint8Array(31).fill(1) }],
  ])('is refused for %s, even when the platform reports a key beside it', async (_what, wrong) => {
    const { provider } = start('android')
    const reported = b64u(new Uint8Array(91).fill(4))
    const answer = (attestation) => {
      const { credentialId: id } = provider
      const response = { clientDataJSON: 'AAAA', attestationObject: provider.attestation(attestation), publicKey: reported }
      return { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response }
    }
    expect(credentialFromJson(answer({})).response.getPublicKey()).not.toBeNull()
    expect(credentialFromJson(answer(wrong)).response.getPublicKey()).toBeNull()

    start('android', { createCredential: () => answer(wrong) })
    await expect(createCredential()).rejects.toBeInstanceOf(AuthenticatorUnavailable)
  })

  it('comes from the platform when the object cannot be read at all', () => {
    const { provider } = start('android')
    const reported = b64u(new Uint8Array(91).fill(4))
    const response = { clientDataJSON: 'AAAA', attestationObject: b64u([0xff]), publicKey: reported }
    const { getPublicKey } = credentialFromJson({ id: provider.credentialId, response }).response
    expect(b64u(new Uint8Array(getPublicKey()))).toBe(reported)
  })

  it('does not come from an object that declares more bytes than it has', () => {
    const { provider } = start('ios')
    const read = (attestationObject) =>
      credentialFromJson({ id: provider.credentialId, response: { clientDataJSON: 'AAAA', attestationObject } }).response.getPublicKey()
    expect(read(provider.attestation())).not.toBeNull()
    expect(read(provider.attestation({ missing: 5 }))).toBeNull()
    expect(read(b64u([0xba, 0xff, 0xff, 0xff, 0xff]))).toBeNull() // a map of 2^32 entries
  })

  it('is the attested one when the platform also reports a key', () => {
    const { provider } = start('android')
    const json = provider.platform.createCredential(
      { requestJson: JSON.stringify({ challenge: 'AAAA', user: { id: 'AAAA', name: 'a' }, rp: { id: DOMAIN, name: 'F' } }) },
      'android'
    )
    const reported = b64u(new Uint8Array(91).fill(4))
    const key = credentialFromJson({ ...json, response: { ...json.response, publicKey: reported } }).response.getPublicKey()
    expect(hex(new Uint8Array(key).slice(-65))).toBe(hex(provider.point))
  })

  it('encodes a view through its own window, not the buffer behind it', () => {
    const view = new Uint8Array([9, 9, 1, 2, 3, 9]).subarray(2, 5)
    expect(encodeBinaries({ a: [view], b: view.slice().buffer })).toEqual({ a: ['AQID'], b: 'AQID' })
  })
})

describe('a passkey sheet left open', () => {
  // Timers run only when a test says so. `delays` is every deadline that was set.
  const clock = () => {
    const set = []
    return {
      delays: () => set.map((t) => t.ms),
      expire: () => set.forEach((t) => t.fn()),
      timers: { setTimer: (fn, ms) => set.push({ fn, ms }), clearTimer: () => {} },
    }
  }

  it.each(PLATFORMS)('%s: is one request for the whole two minutes, never a second at 30 seconds', async (platform) => {
    start(platform)
    const { credentialId } = await createCredential()
    const { delays, expire, timers } = clock()
    const credentials = { get: vi.fn(() => new Promise(() => {})) }
    const waiting = getAssertion({ challenge, credentialId, deps: { credentials, timers } }).catch((err) => err)
    expect(delays()).toEqual([120_000])
    expire()
    expect((await waiting).name).toBe('CeremonyUnanswered')
    expect(credentials.get).toHaveBeenCalledTimes(1)
  })
})

describe('the relying party', () => {
  it('is the domain both shells are associated with, and the web app’s own host', () => {
    expect(tenantWebDomain()).toBe(DOMAIN)
    const withApps = readdirSync(join(REPO, 'tenants'))
      .map((id) => join(REPO, 'tenants', id, 'manifest.json'))
      .filter(existsSync)
      .map((file) => JSON.parse(readFileSync(file, 'utf8')))
      .filter((manifest) => manifest.native)
    expect(withApps.length).toBeGreaterThan(0)
    // A web passkey belongs to the host it was made on. If these ever differ, it cannot open the app.
    for (const { identity } of withApps) expect(new URL(identity.appUrl).hostname).toBe(identity.domains[0])
  })

  it('is unknown, not guessed, for a manifest without a usable one', async () => {
    for (const domains of [undefined, [], ['localhost'], ['127.0.0.1'], ['https://acme.example'], ['acme.example.']]) {
      vi.resetModules()
      vi.doMock('virtual:tenant', () => ({
        activeTenantManifest: { id: 'acme', identity: { domains } }, featureCatalog: [], tenantContractSets: {},
      }))
      const { tenantWebDomain: read } = await vi.importActual('../../config/tenant')
      expect(read()).toBeNull()
    }
    vi.doUnmock('virtual:tenant')
    vi.resetModules()
  })
})

describe('the web path', () => {
  it('hands navigator.credentials the same request objects as before', async () => {
    const create = vi.fn(async () => null)
    const get = vi.fn(async () => null)
    vi.stubGlobal('navigator', { credentials: { create, get } })
    await createCredential().catch(() => {})
    await getAssertion({ challenge, credentialId: 'AQID', prfSalt: new Uint8Array(32) }).catch(() => {})

    const made = create.mock.calls[0][0]
    expect(Object.keys(made).sort()).toEqual(['publicKey', 'signal'])
    expect(made.publicKey.rp).toEqual({ name: 'FairWins' })
    expect(made.publicKey.challenge).toBeInstanceOf(Uint8Array)
    expect(made.publicKey.user.id).toBeInstanceOf(Uint8Array)
    const asked = get.mock.calls[0][0]
    expect(Object.keys(asked).sort()).toEqual(['publicKey', 'signal'])
    expect(Object.keys(asked.publicKey).sort()).toEqual(['allowCredentials', 'challenge', 'extensions', 'timeout', 'userVerification'])
    expect(asked.publicKey.challenge).toBe(challenge)
    expect(asked.publicKey.allowCredentials[0].id).toEqual(new Uint8Array([1, 2, 3]))
  })
})

describe('the web path, called as a browser requires', () => {
  /** A real CredentialsContainer throws "Illegal invocation" for a detached method. */
  function browserCredentials(answer) {
    const container = {
      async create() { return this === container ? answer : Promise.reject(new TypeError('Illegal invocation')) },
      async get() { return this === container ? answer : Promise.reject(new TypeError('Illegal invocation')) },
    }
    vi.stubGlobal('navigator', { credentials: container })
  }
  const sign = async () => {
    const credential = { credentialId: 'AQID', publicKey: { x: `0x${'1'.repeat(64)}`, y: `0x${'2'.repeat(64)}` } }
    const { account } = await buildAccount({
      chainId: 137, credential, accountAddress: `0x${'11'.repeat(20)}`,
      deps: { publicClient: { chain: { id: 137 }, request: async () => '0x01' } },
    })
    return account.sign({ hash: `0x${'22'.repeat(32)}` })
  }

  it('keeps the receiver, and reads a null answer as a cancellation, in all three ceremonies', async () => {
    browserCredentials(null)
    await expect(createCredential()).rejects.toBeInstanceOf(CeremonyCancelled)
    await expect(getAssertion({ challenge })).rejects.toBeInstanceOf(CeremonyCancelled)
    // viem wraps what its signer throws; the cause is ours.
    expect((await sign().catch((err) => err)).cause).toBeInstanceOf(CeremonyCancelled)
  })
})

describe('the plugin contract this adapter was written against', () => {
  const get = (publicKey, rest = { mediation: 'optional' }) => CapacitorPasskey.getCredential({ ...rest, publicKey })

  // Each of these is a fault the adapter works around. One that stops happening means the
  // plugin changed: read it again before touching the adapter or this list.
  it('still needs the mediation key, base64url fields and a relying party', async () => {
    const { calls } = start('android')
    await expect(get({ challenge: 'AAAA', rpId: DOMAIN }, {})).rejects.toThrow(/reading 'id'/)
    await expect(get({ challenge: new Uint8Array([1, 2]), rpId: DOMAIN })).rejects.toThrow(/expected String/)
    expect(requestOf(calls[0]).challenge).toEqual({ 0: 1, 1: 2 })

    // Left to itself it names the shell: `localhost` on Android, nothing at all on iOS.
    await expect(get({ challenge: 'AAAA' })).rejects.toMatchObject({ code: 'SecurityError' })
    expect(requestOf(calls[1]).rpId).toBe('localhost')
    const ios = start('ios')
    await get({ challenge: 'AAAA' }).catch(() => {})
    expect(requestOf(ios.calls[0]).rpId).toBeUndefined()
  })

  it('has not changed since its Swift, Java and JavaScript were read', () => {
    const digest = createHash('sha256')
    for (const file of [
      'dist/esm/index.js',
      'dist/esm/webauthn.js',
      'ios/Sources/CapacitorPasskeyPlugin/CapacitorPasskey.swift',
      'ios/Sources/CapacitorPasskeyPlugin/CapacitorPasskeyPlugin.swift',
      'android/src/main/java/app/capgo/passkey/CapacitorPasskey.java',
      'android/src/main/java/app/capgo/passkey/CapacitorPasskeyPlugin.java',
      'android/build.gradle',
    ]) digest.update(readFileSync(join(PLUGIN_DIR, file)))
    expect(
      digest.digest('hex'),
      'The passkey plugin changed. Re-read these files against support/shellBridge.js and nativeCredentials.js ' +
        '(request fields, response fields, error names, PRF on iOS), run the device protocol in ' +
        'docs/runbooks/native-release-operations.md, then record the new digest.'
    ).toBe('c9b8b266cdb61659a21a4fa9fd1bbbded9b8af7a6376fb042c15ec23abf25533')
  })
})
