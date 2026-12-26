/**
 * Whole-app visual capture + layout measurement — the actor half of the actor-critic loop
 * (see .claude/skills/actor-critic-screens) for changes that touch SHARED styling or copy.
 *
 * The other capture-*.mjs harnesses photograph one surface in many states. This one walks every
 * member surface once, so a before/after pair at the same viewport with the same data can be
 * compared, and records per page what a picture cannot state exactly: horizontal overflow,
 * clipped text, words on screen, distinct type sizes, filled buttons, nested bordered boxes.
 *
 * Usage:
 *   cd frontend && VITE_RELAYER_URL=http://127.0.0.1:9797 npx vite --port 5199 --strictPort --host 127.0.0.1
 *   node scripts/ui/capture-surfaces.mjs --out=/abs/dir [--only=earn,trade] [--sizes=1440,390]
 *        [--themes=light,dark] [--base=http://127.0.0.1:5199] [--full] [--dpr=2]
 *
 * Reads are answered by a loopback chain reached through the member's own RPC override (spec 069)
 * and a loopback gateway; the wallet is an EIP-6963 mock. Everything else is aborted, so a surface
 * that needs another service photographs its honest unavailable state.
 */
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { id: keccakId } = createRequire(resolve(process.cwd(), 'package.json'))('ethers')

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const BASE = arg('base', 'http://127.0.0.1:5199')
const OUT = resolve(arg('out', 'surface-shots'))
const ONLY = arg('only', '').split(',').filter(Boolean)
const SIZES = arg('sizes', '1440,390').split(',').map(Number)
const THEMES = arg('themes', 'light').split(',')
const FULL = process.argv.includes('--full')
const HEIGHTS = { 1440: 900, 1280: 800, 1024: 768, 768: 1024, 390: 844 }

const PORT = 9797
const ORIGIN = `http://127.0.0.1:${PORT}`
const CHAINS = [1, 10, 61, 137, 8453, 42161]
const ACCOUNT = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'
const FRIEND = '0x70997970c51812dc3a010c7d01b50e0d17dc79c8'
const VAULT = '0xcf76db7aa9fb1bfe08e010468f3344bb458abcde'

// ---- loopback chain -------------------------------------------------------------------------------
const word = (v) => BigInt(v).toString(16).padStart(64, '0')
const uint = (v) => `0x${word(v)}`
const str = (text) => {
  const hex = Buffer.from(text, 'utf8').toString('hex')
  return `0x${word(32)}${word(text.length)}${hex.padEnd(64, '0')}`
}
const sel = (signature) => keccakId(signature).slice(0, 10)
// A Map of values: the selector comes from the request, so it must never pick a function to call.
const ANSWERS = new Map([
  [sel('balanceOf(address)'), uint(1234n * 10n ** 6n)],
  [sel('decimals()'), uint(6)],
  [sel('symbol()'), str('USDC')],
  [sel('name()'), str('USD Coin')],
  [sel('allowance(address,address)'), uint(0)],
  [sel('getActiveTier(address,bytes32)'), uint(2)],
  [sel('hasActiveRole(address,bytes32)'), uint(1)],
  [sel('getThreshold()'), uint(2)],
  [sel('nonce()'), uint(3)],
  [sel('isOwner(address)'), uint(1)],
  [sel('VERSION()'), str('1.4.1')],
  [sel('getOwners()'), `0x${word(32)}${word(2)}${word(ACCOUNT)}${word(FRIEND)}`],
])
function rpc(chainId, { id, method, params }) {
  const hex = (n) => `0x${BigInt(n).toString(16)}`
  const ok = (result) => ({ jsonrpc: '2.0', id, result })
  switch (method) {
    case 'eth_chainId': return ok(hex(chainId))
    case 'net_version': return ok(String(chainId))
    case 'eth_blockNumber': return ok(hex(95_000_000))
    case 'eth_getBalance': return ok(hex(2n * 10n ** 18n))
    case 'eth_getCode': return ok('0x60806040')
    case 'eth_gasPrice': case 'eth_maxPriorityFeePerGas': return ok('0x6fc23ac00')
    case 'eth_estimateGas': return ok('0x5208')
    case 'eth_getLogs': return ok([])
    case 'eth_getTransactionCount': return ok('0x1')
    case 'eth_getBlockByNumber':
      return ok({ number: hex(95_000_000), timestamp: hex(Math.floor(Date.now() / 1000)), gasLimit: '0x1c9c380', gasUsed: '0x0', baseFeePerGas: '0x6fc23ac00', hash: uint(1), parentHash: uint(2), miner: `0x${'0'.repeat(40)}`, extraData: '0x', difficulty: '0x0', nonce: '0x0000000000000000', transactions: [], uncles: [] })
    case 'eth_call': {
      const reply = ANSWERS.get(String(params?.[0]?.data || '').slice(0, 10))
      return reply ? ok(reply) : { jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted' } }
    }
    default: return { jsonrpc: '2.0', id, error: { code: -32601, message: `no answer for ${method}` } }
  }
}

// ---- loopback gateway (Predict events, Perps pairs) -------------------------------------------------
const market = (n, label, price) => ({
  conditionId: `0xf${n}`, label, tradable: true, negRisk: false, displayPrice: price, tickSize: '0.01', minOrderSize: '5',
  bestBid: null, bestAsk: null, lastTradePrice: null, volume: '9348387.92', volume24h: '41200.5',
  outcomes: [{ name: 'Yes', tokenId: `7132${n}1`, price }, { name: 'No', tokenId: `7132${n}2`, price: (1 - Number(price)).toFixed(3) }],
})
const event = (slug, title, category, markets) => ({
  slug, title, category, markets, marketCount: markets.length, mutuallyExclusive: markets.length > 1,
  volume: '61605847.12', volume24h: '1820443.90', endDate: '2030-12-10T12:00:00Z', live: null,
})
const EVENTS = [
  event('fed-decision', 'Fed decision in December?', 'economy', [market(1, '25 bps increase', '0.935'), market(2, 'No change', '0.05'), market(3, '50+ bps decrease', '0.004')]),
  event('bitcoin-200k', 'Bitcoin above $200k this year?', 'crypto', [market(4, 'Bitcoin above $200k', '0.31')]),
  event('next-election', 'Who wins the next election?', 'politics', [market(5, 'Incumbent party', '0.48')]),
  event('rain-london', 'Will it rain in London tomorrow?', 'world', [market(6, 'Rain in London', '0.62')]),
]
const pair = (symbol, venue, chainId, price, fundingRate, oi, maxLeverage, vol) => ({
  id: `${venue}:${chainId ?? 'l1'}:${symbol}`, venue, chainId, symbol, base: symbol.split('/')[0], quote: 'USD', variant: null,
  price, fundingRate, fundingIntervalHours: 1, openInterestUsd: oi, maxLeverage, volume24hUsd: vol,
})
const PAIRS = [
  pair('BTC/USD', 'gains', 137, 118432.5, 0.0000072, 8_400_000, 150, null),
  pair('ETH/USD', 'gains', 42161, 4180.25, -0.0000031, 5_100_000, 150, null),
  pair('BTC/USD', 'gmx', 42161, 118431, 0.0000049, 82_000_000, null, null),
  pair('BTC/USD', 'hyperliquid', null, 118433.5, 0.0000125, 1_920_000_000, 40, 2_310_525_977),
  pair('SOL/USD', 'hyperliquid', null, 212.5, 0.0000381, 310_000_000, 20, 640_000_000),
  pair('DOGE/USD', 'hyperliquid', null, 0.31842, 0.0000125, 96_000_000, 10, 120_000_000),
]
const READ = { status: 'read', stale: false }
// Prices by token id, so a book agrees with the listing it belongs to.
const PRICES = Object.fromEntries(EVENTS.flatMap((e) => e.markets).flatMap((m) => m.outcomes).map((o) => [o.tokenId, Number(o.price)]))
const book = (tokenId, confirmedAt) => {
  const mid = PRICES[tokenId] ?? 0.5
  const at = (delta) => Math.min(0.99, Math.max(0.01, mid + delta)).toFixed(2)
  return {
    tokenId, bestBid: at(-0.01), bestAsk: at(0.01), tickSize: '0.01', minOrderSize: '5', negRisk: false, confirmedAt,
    bids: [{ price: at(-0.01), size: '5000' }], asks: [{ price: at(0.01), size: '5000' }],
  }
}
function gateway(path, query) {
  // The Predict routes carry the chain in the path; there is only one, so the stub ignores it.
  const pathname = path.replace(/^\/v1\/polymarket\/\d+\//, '/v1/polymarket/')
  const now = new Date().toISOString()
  const stamp = { confirmedAt: now, serverNow: now, stale: false }
  if (pathname === '/v1/polymarket/events') return { events: EVENTS, next: null, ...stamp }
  if (pathname.startsWith('/v1/polymarket/events/')) {
    const found = EVENTS.find((e) => pathname.endsWith(e.slug))
    return found ? { ...found, description: 'Resolves to the target range announced on the decision date.', resolutionSource: 'https://www.federalreserve.gov/', status: 'open', ...stamp } : null
  }
  if (pathname === '/v1/polymarket/discover') return { live: { count: 0, events: [] }, topics: [{ slug: 'bitcoin', label: 'Bitcoin', events: 1, volume24h: '1000' }], ...stamp }
  if (pathname === '/v1/polymarket/fee-rate') return { builderTakerFeeBps: 50, builderMakerFeeBps: 0, polymarketTakerFeeBps: 0, feeRateBps: 0, fetchedAt: Date.now() }
  if (pathname === '/v1/polymarket/books') return { books: (query.get('token_ids') || '').split(',').filter(Boolean).map((id) => book(id, now)), unreadable: [], ...stamp }
  if (pathname === '/v1/polymarket/prices-history') {
    const mid = PRICES[query.get('token_id')] ?? 0.5
    const nowSec = Math.floor(Date.now() / 1000)
    return { tokenId: query.get('token_id'), range: query.get('range'), points: Array.from({ length: 40 }, (_, i) => ({ t: nowSec - (39 - i) * 300, p: Math.max(0.01, mid + 0.02 * Math.sin(i / 4)).toFixed(3) })), ...stamp }
  }
  if (pathname === '/v1/polymarket/positions') return { positions: [] }
  if (pathname === '/v1/perps/pairs') return { pairs: PAIRS, sources: { gains: { ...READ, chains: [137, 42161] }, gmx: { ...READ, chains: [42161] }, hyperliquid: { ...READ, chains: [] } }, asOf: now }
  if (pathname === '/v1/perps/positions') return { positions: [], sources: { gains: { ...READ, chains: [137] }, hyperliquid: { ...READ, chains: [] } } }
  if (pathname === '/v1/perps/config') return { attribution: { gains: null, gmx: null, hyperliquid: null }, hyperliquidBuilderFee: { bps: 0, capBps: 10, source: 'chain' } }
  return null
}

function startStub() {
  const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end() }
      const { pathname, searchParams } = new URL(req.url, ORIGIN)
      const chain = /^\/rpc\/(\d+)/.exec(pathname)
      if (chain) {
        let body
        try { body = JSON.parse(raw) } catch { res.writeHead(400, headers); return res.end('{}') }
        res.writeHead(200, headers)
        return res.end(JSON.stringify(Array.isArray(body) ? body.map((m) => rpc(Number(chain[1]), m)) : rpc(Number(chain[1]), body)))
      }
      const found = gateway(pathname, searchParams)
      res.writeHead(found ? 200 : 404, headers)
      res.end(JSON.stringify(found ?? { error: { code: 'not_found' } }))
    })
  })
  return new Promise((ok) => server.listen(PORT, '127.0.0.1', () => ok(server)))
}

// ---- surfaces -------------------------------------------------------------------------------------
const tab = (name, id, more = {}) => ({ name, url: `/wallet?tab=${id}`, ...more })
const click = (role, name) => async (page) => { await page.getByRole(role, { name }).first().click({ timeout: 8000 }); await page.waitForTimeout(700) }
// Home's modes are a pill row on desktop and the bottom bar on a phone.
const homeMode = (name) => async (page) => {
  await page.locator(`[role="radio"]:visible, .section-icon-nav button:visible`).filter({ hasText: name }).first().click({ timeout: 8000 })
  await page.waitForTimeout(700)
}
// Paying from a vault: the From control, then the vault's own option.
const fromVault = async (page) => {
  await page.getByRole('button', { name: 'Sending account' }).first().click({ timeout: 8000 })
  await page.getByRole('option', { name: /family treasury/i }).first().click({ timeout: 8000 })
  await page.waitForTimeout(2000)
}
const SURFACES = [
  { name: 'landing', url: '/?stay=1', guest: true },
  { name: 'home-guest', url: '/app', guest: true },
  { name: 'terms', url: '/terms', guest: true },
  { name: 'home', url: '/app' },
  { name: 'home-request', url: '/app', act: homeMode(/request/i) },
  { name: 'home-wager', url: '/app', act: homeMode(/wager/i) },
  { name: 'home-vault', url: '/app', act: fromVault },
  { name: 'nav-drawer', url: '/app', act: click('button', /menu|navigation/i) },
  tab('account-portfolio', 'account&view=portfolio'),
  tab('account-activity', 'account&view=activity'),
  tab('account-stats', 'account&view=stats'),
  tab('earn', 'earn'),
  tab('trade-swap', 'trade'),
  tab('trade-wrap', 'trade&view=wrap'),
  tab('trade-perps', 'trade&view=perps'),
  tab('collect', 'collectibles'),
  tab('predict', 'predict'),
  tab('predict-event', 'predict&event=fed-decision'),
  tab('trade-bridge', 'trade&view=bridge'),
  tab('protect', 'custody'),
  tab('address-book', 'addressbook'),
  tab('recovery', 'security'),
  tab('reporting', 'reports'),
  tab('apps', 'apps'),
  tab('assistant', 'assistant'),
  tab('membership', 'membership'),
  tab('network', 'network'),
  tab('settings', 'settings'),
  { name: 'vouchers', url: '/vouchers' },
  { name: 'admin', url: '/admin' },
]

function seed({ theme, account, friend, vault, chains, origin, guest }) {
  const set = (k, v) => window.localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
  set('themeMode', theme)
  set('dev_warning_banner_dismissed', 'true')
  set('fairwins.entryGate.ack.v1', { terms: null, risk: null, at: new Date(0).toISOString() })
  set('fw_global_prefs', { network_endpoints: Object.fromEntries(chains.map((c) => [c, { url: `${origin}/rpc/${c}`, failoverUrl: `${origin}/rpc/${c}/b` }])) })
  if (guest) return
  set(`fw_user_${account}_custody_vault_references`, [{ chainId: 137, address: vault, label: 'Family treasury' }])
  set(`fw_user_${account}_addressBook`, { version: 1, entries: [{ address: friend, nickname: 'Dana', createdAt: 1, updatedAt: 1 }], ...{} })
  const provider = {
    isMetaMask: true, selectedAddress: account, chainId: '0x89', _cb: {},
    on(e, cb) { (this._cb[e] ||= []).push(cb) },
    removeListener(e, cb) { this._cb[e] = (this._cb[e] || []).filter((f) => f !== cb) },
    async request({ method, params }) {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account]
      const res = await fetch(`${origin}/rpc/137`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
      return (await res.json()).result ?? null
    },
  }
  window.ethereum = provider
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'c0ffee00-0000-4000-8000-000000000060', name: 'Capture Wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', rdns: 'app.fairwins.capture' }, provider }) }))
  window.addEventListener('eip6963:requestProvider', announce)
  announce()
}

/** What the page weighs, measured in the page. */
function measure() {
  const vw = document.documentElement.clientWidth
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.opacity !== '0' }
  const all = [...document.body.querySelectorAll('*')].filter((el) => !el.closest('svg') && visible(el))
  const boxed = (el) => { const s = getComputedStyle(el); return parseFloat(s.borderTopWidth) > 0 && parseFloat(s.borderLeftWidth) > 0 && s.borderTopStyle !== 'none' && !/BUTTON|INPUT|SELECT|TEXTAREA|A/.test(el.tagName) && el.getBoundingClientRect().width > 120 && el.getBoundingClientRect().height > 48 }
  const ownText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
  const label = (el) => `${el.tagName.toLowerCase()}.${String(el.className?.baseVal ?? el.className).split(' ').slice(0, 2).join('.')}`
  const scroller = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true } return false }
  const text = all.filter(ownText)
  const count = (list) => list.reduce((m, v) => ((m[v] = (m[v] || 0) + 1), m), {})
  const main = document.querySelector('main') || document.body
  return {
    height: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > vw ? document.documentElement.scrollWidth - vw : 0,
    offscreen: [...new Set(all.filter((el) => el.getBoundingClientRect().right > vw + 1 && !scroller(el)).map(label))].slice(0, 6),
    clipped: [...new Set(text.filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'hidden').map((el) => `${label(el)} "${el.textContent.trim().slice(0, 30)}"`))].slice(0, 8),
    words: main.innerText.split(/\s+/).filter(Boolean).length,
    sizes: count(text.map((el) => getComputedStyle(el).fontSize)),
    tiny: [...new Set(text.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => `${label(el)} ${getComputedStyle(el).fontSize}`))].slice(0, 10),
    uppercase: [...new Set(text.filter((el) => getComputedStyle(el).textTransform === 'uppercase').map((el) => `${label(el)} "${el.textContent.trim().slice(0, 24)}"`))].slice(0, 12),
    accentEdges: [...new Set(all.filter((el) => { const s = getComputedStyle(el); return parseFloat(s.borderLeftWidth) >= 3 && s.borderLeftStyle !== 'none' && !/, 0\)$/.test(s.borderLeftColor) && (s.borderLeftColor !== s.borderTopColor || parseFloat(s.borderTopWidth) === 0) }).map(label))].slice(0, 8),
    nestedBoxes: [...new Set(all.filter((el) => boxed(el) && (() => { for (let p = el.parentElement; p; p = p.parentElement) if (boxed(p)) return true; return false })()).map(label))].slice(0, 10),
    srVisible: [...new Set(all.filter((el) => el.classList.contains('sr-only')).map((el) => el.textContent.trim().slice(0, 40)))],
    headings: [...main.querySelectorAll('h1,h2,h3')].filter(visible).map((h) => `${h.tagName}:${h.textContent.trim().slice(0, 40)}`).slice(0, 20),
  }
}

async function capture(browser, surface, width, theme) {
  const height = HEIGHTS[width] || 900
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: Number(arg('dpr', '1')) })
  const base = new URL(BASE).origin
  await context.route('**/*', (route) => {
    const url = route.request().url()
    return [base, ORIGIN, 'data:', 'blob:'].some((p) => url.startsWith(p)) ? route.continue() : route.abort()
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 160)))
  await page.addInitScript(seed, { theme, account: ACCOUNT, friend: FRIEND, vault: VAULT, chains: CHAINS, origin: ORIGIN, guest: Boolean(surface.guest) })
  try {
    await page.goto(`${BASE}${surface.url}`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => document.querySelector('#root')?.innerText.length > 40, null, { timeout: 45_000 })
    await page.addStyleTag({ content: '.dev-warning-banner,.notification{display:none!important}' })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(3000)
    // Balances arrive after first paint: wait for the skeletons to go, so two runs show the same data.
    await page
      .waitForFunction(() => !document.querySelector('.portfolio-skeleton') && !/Reading balances/.test(document.body.innerText), null, { timeout: 15_000 })
      .catch(() => {})
    if (surface.act) await surface.act(page).catch((e) => errors.push(`act: ${String(e.message).split('\n')[0]}`))
    const name = `${surface.name}-${width}-${theme}`
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: FULL && surface.name !== 'nav-drawer' })
    return { name, ...(await page.evaluate(measure)), errors }
  } finally {
    await context.close()
  }
}

mkdirSync(OUT, { recursive: true })
const stub = await startStub()
const browser = await chromium.launch()
const jobs = SURFACES.filter((s) => !ONLY.length || ONLY.includes(s.name)).flatMap((s) => SIZES.flatMap((w) => THEMES.map((t) => [s, w, t])))
const results = []
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const run = () => capture(browser, ...job)
    const result = await run().catch(run).catch((e) => ({ name: `${job[0].name}-${job[1]}-${job[2]}`, failed: String(e.message).split('\n')[0] }))
    results.push(result)
    console.log(result.failed ? `✗ ${result.name}: ${result.failed}` : `✓ ${result.name} words=${result.words} h=${result.height} overflow=${result.overflowX}${result.errors.length ? ` errors=${result.errors.join(' | ')}` : ''}`)
  }
}))
results.sort((a, b) => a.name.localeCompare(b.name))
writeFileSync(join(OUT, 'measurements.json'), JSON.stringify(results, null, 1))
await browser.close()
stub.close()
if (results.some((r) => r.failed)) process.exitCode = 1
