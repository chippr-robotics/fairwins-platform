/**
 * viem PublicClient factory — the read side of spec 110's one EVM seam (Phase 1, #1592).
 *
 * The chain-parameterized replacement for `utils/rpcProvider.js#getReadProvider`. Everything
 * that seam resolved is resolved here, through the same spec-069/107 machinery, with the same
 * precedence: member endpoint → platform-issued keyed access → build default. What it does NOT
 * port is ethers' `_lastFatalError` eviction workaround — viem's fallback transport has no
 * terminal "no runners" state to work around, so the workaround is deleted with its disease.
 *
 * Client identity rules (they are the API, not an optimization):
 * - ONE client per chain, cached keyed on the RESOLVED ROUTE. A member editing their endpoint
 *   in Network settings changes the key and the next read rebuilds; nothing else does.
 * - An issued-access token rides per REQUEST (`onFetchRequest`), never in the cache key or a
 *   URL: rotation must not tear down the client (the mini-app host's identity-stable wrapper
 *   precedent), and the failover leg — a different host — never sees the credential.
 * - Member credential headers attach to the PRIMARY transport only, as static fetch headers,
 *   never written into a URL (spec 069's absolute rule).
 */
import { createPublicClient, fallback, http, HttpRequestError } from 'viem'
import { resolveRpcEndpoints } from '../network/rpcEndpoints'
import { redactRpcUrl } from '../network/endpointStore'
import { ensureIssuedAccess, currentTokenFor } from '../network/issuedAccess'
import { acquire, penalize } from './hostLimiter'
import { logScanEndpointFor, DEFAULT_LOG_RANGE } from '../../config/logScanEndpoints'

/**
 * DIVERGENCE 24 — the transport RETRIED where ethers made one request, and it is not a latency
 * detail on this app.
 *
 * viem's `http()` retries 403/408/413/429/500/502/503/504 **and any error carrying no status at
 * all** (a network failure), three times, at 150ms exponential backoff. ethers retried exactly
 * ONE status — 429 — with its own throttle backoff, and made a single attempt at everything else.
 *
 * Every three-state reader here renders a failed read as `unreadable` and says so, and the sweeps
 * that produce those readings are SEQUENTIAL: `RoleContext` loops over roles, and `hasRoleOnChain`
 * loops over candidate contracts inside each one. Multiplying every failed read by four and adding
 * ~1s of backoff to each turned a total outage from "seconds to Could Not Verify Access" into
 * minutes — at exactly the moment an incident commander is trying to get in. The admin console's
 * own e2e case for that screen (AD-03, every chain dead) is what caught it.
 *
 * So the transport makes ONE attempt, and the 429 case ethers did back off from is reproduced
 * here rather than dropped: same trigger, same jittered slot backoff, same 12-attempt ceiling,
 * `retry-after` honoured. One deliberate difference — ethers read `retry-after` as MILLISECONDS
 * (`parseInt(retryAfter)` straight into its wait), and the header is specified in SECONDS. That
 * is an ethers bug, not a behaviour worth preserving, so it is read as seconds here.
 */
const THROTTLE_SLOT_INTERVAL_MS = 250 // ethers' FetchRequest SLOT_INTERVAL
const THROTTLE_MAX_ATTEMPTS = 12 // ethers' FetchRequest MAX_ATTEMPTS

/**
 * `fetch`, retrying ONLY a 429 — ethers' throttle rule, and nothing else.
 *
 * Exported for the suite that pins it: a 503 must be attempted exactly once, and a 429 must back
 * off and try again, which are the two halves of the divergence above.
 */
export async function throttledFetch(input, init) {
  for (let attempt = 0; ; attempt += 1) {
    // Paced PER HOST (lib/chains/hostLimiter.js): a burst from every surface at once stays inside
    // the rate the host accepts, and a back-off one request earned holds every request to that host.
    await acquire(input)
    const response = await fetch(input, init)
    if (response.status !== 429 || attempt + 1 >= THROTTLE_MAX_ATTEMPTS) return response
    const retryAfter = response.headers?.get?.('retry-after')
    const delay = /^[1-9][0-9]*$/.test(retryAfter ?? '')
      ? Number(retryAfter) * 1000
      : THROTTLE_SLOT_INTERVAL_MS * Math.trunc(Math.random() * 2 ** attempt)
    // Host-wide, so the other in-flight requests stop hammering it too; `acquire` above waits it out.
    if (delay > 0) penalize(input, delay)
  }
}

/** As much of a node's own words as a member is shown. */
const MAX_WORDS = 200

/**
 * A node's own words, with nothing in them that the request carried: an endpoint can repeat the URL or the
 * key it was called with. Other URLs (its own upstream) keep only their host.
 */
function withoutCredentials(words, input, init) {
  const { pathname, searchParams } = new URL(String(input))
  const inUrl = [...pathname.split('/'), ...searchParams.values()].filter((part) => part.length >= 8)
  const inHeaders = [...new Headers(init?.headers)]
    .filter(([name]) => name !== 'content-type')
    .flatMap(([, value]) => [value, ...value.split(/\s+/).filter((part) => part.length >= 4)])
  const said = [...inUrl, ...inHeaders]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .reduce((text, secret) => text.replaceAll(secret, '…'), words.replace(/\b(?:https?|wss?):\/\/\S+/gi, redactRpcUrl))
    .replace(/\s+/g, ' ')
    .trim()
  return said.length > MAX_WORDS ? `${said.slice(0, MAX_WORDS)}…` : said
}

/** The requests of one body: viem sends an array where the chain batches, a lone request included. */
function requestsIn(body) {
  try {
    return [JSON.parse(body)].flat()
  } catch {
    return []
  }
}

const SEND = 'eth_sendRawTransaction'
const isRpcError = (e) => typeof e?.code === 'number' && typeof e.message === 'string'

/**
 * A failed body that answers each request of a batch by id, as viem can read it: every read gets its own
 * entry, and whatever has none gets the HTTP failure. So does a send, whatever its entry says, because an
 * endpoint that failed may have passed it on first. `null` when the body holds no read's answer.
 *
 * viem throws one error for a whole batch under an HTTP failure. The code here is the one for "the
 * endpoint's own failure", which is never a verdict on a transaction, and the status travels with it.
 */
function answersById(requests, answers, failureOf) {
  const own = ({ id }) => answers.find((a) => a?.id === id)
  const isOwnAnswer = (a) => a != null && ('result' in a || isRpcError(a.error))
  if (!requests.some((r) => r.method !== SEND && isOwnAnswer(own(r)))) return null
  return requests.map((r) => {
    const answer = own(r)
    if (r.method !== SEND && isOwnAnswer(answer)) return answer
    const { status, details, endpointAnswer } = failureOf(isRpcError(answer?.error) ? answer.error.message : '')
    return { jsonrpc: '2.0', id: r.id, error: { code: -32603, message: details || `HTTP ${status}`, status, endpointAnswer } }
  })
}

/**
 * A body that arrived well, with the words of each error a send got put beside that error as
 * `endpointAnswer`, safe to show. Nothing else in it changes, so a refusal still reads as one. `null` when no
 * send got an error.
 */
function withNodeWords(requests, body, wordsOf) {
  const isSend = ({ id }) => requests.every((r) => r.method === SEND) || requests.find((r) => r.id === id)?.method === SEND
  const answers = [body].flat()
  if (!answers.some((a) => a?.error && isSend(a))) return null
  const marked = answers.map((a) => {
    if (!a?.error || !isSend(a)) return a
    const words = isRpcError(a.error) ? wordsOf(a.error.message) : ''
    // Always written, so that one the node put there itself is never shown.
    return { ...a, error: { ...a.error, endpointAnswer: words ? `The network endpoint said: “${words}”.` : undefined } }
  })
  return Array.isArray(body) ? marked : marked[0]
}

const asResponse = (body) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

/**
 * `throttledFetch`, keeping the HTTP status of a failed send.
 *
 * viem drops the status when the body of an HTTP failure holds a JSON-RPC error, so a gateway's 503
 * would read as the node refusing the transaction (`broadcastOutcome.js`). That one case throws here,
 * without the endpoint's path, which can hold a key. Any other response goes back to viem unread. Only
 * for sending: a read that fails this way is better off with the node's error.
 *
 * viem calls every such failure "HTTP request failed." The member is shown `shortMessage`, so it says here
 * what the status was and what the node said (B-119). `endpointAnswer` is the same sentence, for a caller
 * with a sentence of its own to put it after. Where reads share the body, each gets its own answer if the
 * body has one (`answersById`). Otherwise they all get this one error, which then keeps viem's words on top.
 * An error that came with HTTP 200 keeps its code and its message, and gets an `endpointAnswer` too.
 */
export async function nodeFetch(input, init) {
  const response = await throttledFetch(input, init)
  if (!String(init?.body ?? '').includes(`"${SEND}"`)) return response
  const body = await response.clone().json().catch(() => null)
  const requests = requestsIn(init.body)
  if (response.ok) {
    const marked = withNodeWords(requests, body, (words) => withoutCredentials(words, input, init))
    return marked ? asResponse(marked) : response
  }
  const answers = [body].flat()
  const onlySends = requests.every(({ method }) => method === SEND)
  const failureOf = (words) => {
    const details = withoutCredentials(words, input, init)
    const endpointAnswer = `The network endpoint answered with an error (HTTP ${response.status})${details ? ` and said: “${details}”.` : '.'}`
    return { status: response.status, details, endpointAnswer }
  }
  const batch = onlySends ? null : answersById(requests, answers, failureOf)
  if (batch) return asResponse(batch)
  const error = answers.map((a) => a?.error).find(isRpcError)
  if (!error) return response
  const { details, endpointAnswer } = failureOf(error.message)
  const failure = new HttpRequestError({
    details,
    headers: response.headers,
    status: response.status,
    url: redactRpcUrl(String(input)),
  })
  failure.endpointAnswer = endpointAnswer
  if (onlySends) failure.shortMessage = endpointAnswer
  throw failure
}

/** The attempt policy every transport here is built with (see DIVERGENCE 24 above). */
const SINGLE_ATTEMPT = { retryCount: 0, fetchFn: nodeFetch }

/**
 * ETC mainnet (61) and Mordor (63): their Caddy-fronted core-geth/besu endpoints answer
 * JSON-RPC batches unreliably (see the history in utils/rpcProvider.js, which keeps the
 * legacy copy of this set until Phase 1 retires it). Everything else batches, preserving
 * the request volume the ethers path had (ethers batched by default; viem does not).
 */
const NO_BATCH_CHAIN_IDS = new Set([61, 63])

const clientCache = new Map() // chainId -> { key, client }

/** Minimal chain descriptor — reads pass explicit addresses, so no full chain config is needed. */
function chainDescriptor(chainId) {
  const id = Number(chainId)
  return {
    id,
    name: `chain-${id}`,
    nativeCurrency: { name: 'Native', symbol: 'NATIVE', decimals: 18 },
    rpcUrls: { default: { http: [] } },
  }
}

function primaryTransport(route, chainId) {
  const batch = NO_BATCH_CHAIN_IDS.has(Number(chainId)) ? false : true
  const options = { batch, ...SINGLE_ATTEMPT }
  const memberRoute = route.source === 'member' && route.primary ? route.primary : null
  const issuedRoute = route.source === 'issued' && route.primary ? route.primary : null
  if (memberRoute?.headers && Object.keys(memberRoute.headers).length > 0) {
    options.fetchOptions = { headers: { ...memberRoute.headers } }
  }
  if (issuedRoute) {
    // Per-request injection: the token the store holds NOW, not the one held at build time.
    // The plain `init` goes back, not the Request: `nodeFetch` has to read the body to know a send from a
    // read, and a Request's body is a stream that can be sent only once, so a 429 could not be tried again.
    options.onFetchRequest = (_request, init) => {
      const token = currentTokenFor(chainId)
      return token ? { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } } : init
    }
  }
  return http(route.primary.url, options)
}

/**
 * The viem client for a chain, or null when the chain has no endpoint at all — the same
 * "null means no route" contract `getReadProvider` had, so three-state readers keep their
 * unreadable path.
 *
 * @param {number} chainId
 * @returns {import('viem').PublicClient|null}
 */
export function getPublicClient(chainId) {
  if (chainId == null) return null
  const route = resolveRpcEndpoints(chainId)
  if (!route.primary) return null

  // Keep issued access warm exactly as the ethers seam did (spec 107): fire-and-forget,
  // single-flight, cooldown-guarded; a member override makes it moot.
  if (route.source !== 'member') ensureIssuedAccess(chainId)

  const failoverUrl =
    route.failover && route.failover.url !== route.primary.url ? route.failover.url : null
  const key = JSON.stringify([
    route.source ?? 'default',
    route.primary.url,
    route.primary.headers ?? null,
    failoverUrl,
  ])

  const existing = clientCache.get(chainId)
  if (existing && existing.key === key) return existing.client

  const batch = NO_BATCH_CHAIN_IDS.has(Number(chainId)) ? false : true
  const transport = failoverUrl
    ? // Ordered, un-ranked: primary first, failover only when it errors or stalls — the
      // quorum-1 semantics the member configured the failover for.
      // `retryCount: 0` on the fallback itself as well: it carries its own retry of the WHOLE
      // ordered sequence, so leaving it at the default would re-multiply what the leg transports
      // no longer do.
      fallback([primaryTransport(route, chainId), http(failoverUrl, { batch, ...SINGLE_ATTEMPT })], {
        rank: false,
        retryCount: 0,
      })
    : primaryTransport(route, chainId)

  const client = createPublicClient({ chain: chainDescriptor(chainId), transport })
  clientCache.set(chainId, { key, client })
  return client
}

const logClientCache = new Map() // chainId -> { key, client }

/**
 * Where event HISTORY is read from, and the widest `eth_getLogs` span to start with.
 *
 * Returns `{ client, maxRange, source }`. `client` is a DEDICATED log client only when the chain's
 * public log endpoint applies (config/logScanEndpoints.js names one and the member has not set
 * their own); otherwise it is null and the caller reads history through `getPublicClient(chainId)`
 * as before. Precedence: a MEMBER endpoint (spec 069) wins outright — they chose where their reads
 * go, and it is usually a keyed node; its width is unknown, so the scanner starts at the common
 * default and adapts. Then the chain's public log endpoint, because the build-default rail on most
 * public providers refuses historical `eth_getLogs`. Then the normal route.
 *
 * The dedicated client is unbatched: a JSON-RPC batch of wide `eth_getLogs` is one HTTP request the
 * host counts as many, and one oversized member fails the whole batch.
 *
 * @returns {{ client: import('viem').PublicClient|null, maxRange: number, source: string }}
 */
export function getLogScanClient(chainId) {
  const route = chainId != null ? resolveRpcEndpoints(chainId) : null
  const endpoint = logScanEndpointFor(chainId)
  if (route?.source === 'member' && route.primary) return { client: null, maxRange: DEFAULT_LOG_RANGE, source: 'member' }
  if (!endpoint.url) return { client: null, maxRange: endpoint.maxRange, source: route?.source ?? 'default' }
  const existing = logClientCache.get(chainId)
  if (existing && existing.key === endpoint.url) return { client: existing.client, maxRange: endpoint.maxRange, source: 'logs' }
  const client = createPublicClient({
    chain: chainDescriptor(chainId),
    transport: http(endpoint.url, { batch: false, ...SINGLE_ATTEMPT }),
  })
  logClientCache.set(chainId, { key: endpoint.url, client })
  return { client, maxRange: endpoint.maxRange, source: 'logs' }
}

/** Exported for tests — clears cached clients so route changes can be exercised. */
export function __resetPublicClientCache() {
  clientCache.clear()
  logClientCache.clear()
}

/** The batching decision, mirrored from the legacy seam for callers/tests that need it. */
export function chainUsesUnbatchedRpc(chainId) {
  return chainId != null && NO_BATCH_CHAIN_IDS.has(Number(chainId))
}
