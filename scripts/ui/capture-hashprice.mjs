/**
 * Visual capture harness for spec 124 (Trade ▸ Hashprice) — the actor half of the actor-critic
 * loop (see .claude/skills/actor-critic-screens). Final shots + findings live in
 * `specs/124-hashprice-perp/screenshots/`.
 *
 * Usage:
 *   VITE_NETWORK_ID=63 npm run dev --workspace frontend -- --port 5199 --strictPort   # terminal 1
 *   node scripts/ui/capture-hashprice.mjs [baseUrl]
 *
 * Real machinery over posed pixels: every figure is a REAL read by the app against a loopback
 * stub of Mordor (chain 63), routed there by the spec-069 member RPC override, with results
 * ABI-encoded from the shipped `frontend/src/abis/HashPerp.js`. The wallet is an EIP-6963 mock.
 *
 * ONE thing is posed, and it is named: the committed config records NO account factory on any
 * network, so the trading states (ticket, account, positions, sheets) cannot exist in the shipped
 * app yet. For those scenarios the harness rewrites the dev server's `config/contracts.js`
 * RESPONSE (never the file) to carry a stand-in factory address on Mordor. The read-only and
 * unreadable scenarios run against the config exactly as committed.
 */
import { createServer } from 'node:http'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { Interface, getAddress } = createRequire(resolve(process.cwd(), 'package.json'))('ethers')
const abiUrl = (name) => pathToFileURL(resolve(process.cwd(), `frontend/src/abis/${name}.js`)).href
const { HASH_PERP_ABI } = await import(abiUrl('HashPerp'))
const { HASH_PERP_ACCOUNT_ABI } = await import(abiUrl('HashPerpAccount'))
const { HASH_PERP_ACCOUNT_FACTORY_ABI } = await import(abiUrl('HashPerpAccountFactory'))
const { FEE_ROUTER_ABI } = await import(abiUrl('FeeRouter'))

const BASE = process.argv[2] || 'http://127.0.0.1:5199'
const OUT = resolve(process.cwd(), 'specs/124-hashprice-perp/screenshots')
const DESKTOP = { width: 1280, height: 900 }
const MOBILE = { width: 390, height: 844 }
const PORT = 9863
const CHAIN_ID = 63
const E18 = 10n ** 18n

const WALLET = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266'
const MARKET = '0x78f8f9de398516f1381ddefbfc367297cc6fc737'
const FACTORY = '0x00000000000000000000000000000000fac70124' // stand-in, posed (see header)
const ACCOUNT = '0x000000000000000000000000000000000acc0124'
const ROUTER = '0x5249e3008cb1eb81b5bf39148b7760b1c36e516e'
const TREASURY = '0x00000000000000000000000000000000000fee00'
const ZERO = '0x0000000000000000000000000000000000000000'

const perp = new Interface(HASH_PERP_ABI)
const account = new Interface(HASH_PERP_ACCOUNT_ABI)
const factory = new Interface(HASH_PERP_ACCOUNT_FACTORY_ABI)
const router = new Interface(FEE_ROUTER_ABI)

/** Build a result tuple from an object by the ABI's own field names; unnamed fields are zero. */
function fill(type, value) {
  if (type.baseType === 'array') return (value || []).map((v) => fill(type.arrayChildren, v))
  if (type.baseType === 'tuple') return type.components.map((c) => fill(c, value?.[c.name]))
  if (value !== undefined) return value
  if (type.type === 'bool') return false
  if (type.type === 'address') return ZERO
  return 0n
}
const encode = (iface, name, value) => {
  const fn = iface.getFunction(name)
  return iface.encodeFunctionResult(fn, fn.outputs.map((o, i) => fill(o, Array.isArray(value) ? value[i] : value)))
}

// Mordor's parameter set, as deployed.
const PARAMS = {
  eraLength: 2_000_000n, unitHashrate: 1000n, noticeBlocks: 300n, readingBlocks: 10n, windowReadings: 15n,
  minReadings: 3n, fundingIntervalBlocks: 6600n, initialMarginRatio: (15n * E18) / 10n,
  maintenanceMarginRatio: (85n * E18) / 100n, closeoutMarginRatio: E18 / 4n, liquidationPenaltyRatio: E18 / 20n,
  premiumScale: E18 / 10n, fundingK: E18 / 8n, fundingCap: E18 / 100n, minNotional: E18 / 50n,
  maxOpenInterest: 1000n * E18, executionBounty: E18 / 1000n, readingBounty: 20_000_000_000_000n,
}
const BLOCK = 17_702_340n
const INDEX = 4_180_000_000_000_000n // 0.00418 METC per kH/s per day
const marketView = (over = {}) => ({
  blockNumber: BLOCK, index: INDEX, mark: 4_236_000_000_000_000n, fundingRate: 1_340_000_000_000_000n,
  skew: 6n * E18, readings: 15n, ready: true, longOpenInterest: 180n * E18, shortOpenInterest: 126n * E18,
  longPending: 12n * E18, shortPending: 0n, requestPrice: 1_020_000_000_000_000n, positionCount: 3n,
  queuedRequests: 2n, dueRequests: 0n, ...over,
})
const position = (id, p, v) => ({
  id,
  position: { owner: ACCOUNT, listIndex: id, entryAcc: 0n, activeFromBlock: BLOCK - 4000n, closeFromBlock: 0n, ...p },
  ...v,
})
const POSITIONS = [
  position(41n, { isLong: false, active: true, size: 40n * E18, margin: 300_000_000_000_000_000n }, {
    equity: 318_400_000_000_000_000n, closeValue: 318_400_000_000_000_000n, notional: 167_200_000_000_000_000n,
    maintenanceMargin: 142_120_000_000_000_000n, effectiveSize: 40n * E18,
  }),
  position(57n, { isLong: true, active: false, size: 12n * E18, margin: 90_000_000_000_000_000n, activeFromBlock: BLOCK + 212n }, {
    equity: 90_000_000_000_000_000n, closeValue: 90_000_000_000_000_000n, notional: 50_160_000_000_000_000n,
    maintenanceMargin: 42_636_000_000_000_000n,
  }),
  position(33n, { isLong: true, active: true, size: 25n * E18, margin: 170_000_000_000_000_000n, closeFromBlock: BLOCK + 96n }, {
    equity: 161_250_000_000_000_000n, closeValue: 161_250_000_000_000_000n, notional: 104_500_000_000_000_000n,
    maintenanceMargin: 88_825_000_000_000_000n, effectiveSize: 17_500_000_000_000_000_000n,
  }),
]

/** What the stub chain answers. Replaced per scenario; the stub reads it on every request. */
let world = {}
const baseWorld = () => ({
  down: false, market: marketView(), hasAccount: false, balance: 0n, positions: [], feeBps: 0,
  wallet: 25n * E18,
  // `total` above what the app pages through, with `logsDown`, is the one state where the list
  // cannot be completed: the account's own log is how positions past the bound are found.
  total: null, logsDown: false,
})

function ethCall({ to, data }) {
  const target = String(to || '').toLowerCase()
  const sel = String(data || '').slice(0, 10)
  const is = (iface, name) => iface.getFunction(name).selector === sel
  if (target === MARKET) {
    if (is(perp, 'getMarket')) return encode(perp, 'getMarket', world.market)
    if (is(perp, 'getParams')) return encode(perp, 'getParams', PARAMS)
    if (is(perp, 'REQUEST_PRICE')) return encode(perp, 'REQUEST_PRICE', [2_000_000_000_000_000n])
    if (is(perp, 'MIN_SIZE')) return encode(perp, 'MIN_SIZE', [10n ** 12n])
    if (is(perp, 'positionCount')) return encode(perp, 'positionCount', [world.total ?? BigInt(world.positions.length)])
    if (is(perp, 'getPositions')) {
      // The stand-in market holds the posed positions in its first page and none of this account's after.
      const [offset] = perp.decodeFunctionData('getPositions', data)
      return encode(perp, 'getPositions', [offset === 0n ? world.positions : []])
    }
  }
  if (target === FACTORY) {
    if (is(factory, 'accountOf')) return encode(factory, 'accountOf', [world.hasAccount ? ACCOUNT : ZERO])
    if (is(factory, 'feeRouter')) return encode(factory, 'feeRouter', [ROUTER])
    if (is(factory, 'openTerms')) return encode(factory, 'openTerms', [BigInt(world.feeBps), world.feeBps ? TREASURY : ZERO])
  }
  if (target === ACCOUNT && is(account, 'balance')) return encode(account, 'balance', [world.balance])
  // The app uses no address until the account itself names the member as its owner.
  if (target === ACCOUNT && is(account, 'owner')) return encode(account, 'owner', [WALLET])
  if (target === ROUTER) {
    if (is(router, 'getService')) return encode(router, 'getService', [{ capBps: 250n, feeBps: BigInt(world.feeBps), kind: 2n }])
    if (is(router, 'treasury')) return encode(router, 'treasury', [TREASURY])
  }
  return '0x'
}

function startStub() {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
      if (req.method === 'OPTIONS') { res.writeHead(204, headers); return res.end() }
      if (world.down) { res.writeHead(503, headers); return res.end('{}') }
      const answerOne = ({ method, params, id }) => {
        let result
        switch (method) {
          case 'eth_chainId': result = `0x${CHAIN_ID.toString(16)}`; break
          case 'net_version': result = String(CHAIN_ID); break
          case 'eth_blockNumber': result = `0x${BLOCK.toString(16)}`; break
          case 'eth_getBalance': result = `0x${world.wallet.toString(16)}`; break
          case 'eth_gasPrice': result = '0x3b9aca00'; break
          case 'eth_estimateGas': result = '0x61a80'; break
          case 'eth_getCode': result = '0x00'; break
          case 'eth_getBlockByNumber':
            result = { number: `0x${BLOCK.toString(16)}`, gasLimit: '0x7a1200', gasUsed: '0x0', timestamp: '0x0', transactions: [] }
            break
          case 'eth_call': result = ethCall(params?.[0] || {}); break
          case 'eth_getLogs':
            if (world.logsDown) return { jsonrpc: '2.0', id, error: { code: -32000, message: 'historical logs are not served here' } }
            result = []
            break
          default: result = '0x'
        }
        return { jsonrpc: '2.0', id, result }
      }
      let payload
      try { payload = JSON.parse(body || '{}') } catch { payload = {} }
      res.writeHead(200, headers)
      res.end(JSON.stringify(Array.isArray(payload) ? payload.map(answerOne) : answerOne(payload)))
    })
  })
  return new Promise((ok) => server.listen(PORT, '127.0.0.1', () => ok(server)))
}

const RPC = `http://127.0.0.1:${PORT}`

async function preparePage(context, { theme, connected = true, walletChain = CHAIN_ID }) {
  const page = await context.newPage()
  await page.addInitScript(
    ({ theme, account, chainId, rpc, connected }) => {
      window.localStorage.setItem('themeMode', theme)
      window.localStorage.setItem('dev_warning_banner_dismissed', 'true')
      window.localStorage.setItem('fairwins.entryGate.ack.v1', JSON.stringify({ terms: null, risk: null, at: new Date(0).toISOString() }))
      window.localStorage.setItem('fw_global_prefs', JSON.stringify({ network_endpoints: { 63: { url: rpc } } }))
      if (!connected) return
      const provider = {
        isMetaMask: true,
        selectedAddress: account,
        chainId: `0x${chainId.toString(16)}`,
        _callbacks: {},
        on(event, cb) { ;(this._callbacks[event] = this._callbacks[event] || []).push(cb) },
        removeListener(event, cb) { this._callbacks[event] = (this._callbacks[event] || []).filter((f) => f !== cb) },
        async request({ method, params }) {
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [account]
          if (method === 'eth_chainId') return `0x${chainId.toString(16)}`
          if (method === 'net_version') return String(chainId)
          if (chainId !== 63) return '0x'
          const res = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
          return (await res.json()).result
        },
      }
      window.ethereum = provider
      const announce = () =>
        window.dispatchEvent(
          new CustomEvent('eip6963:announceProvider', {
            detail: Object.freeze({
              info: { uuid: 'c0ffee00-0000-4000-8000-000000000124', name: 'Capture Wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', rdns: 'app.fairwins.capture' },
              provider,
            }),
          }),
        )
      window.addEventListener('eip6963:requestProvider', announce)
      announce()
    },
    { theme, account: WALLET, chainId: walletChain, rpc: RPC, connected },
  )
  return page
}

async function land(page, waitFor = '.hp-tiles') {
  await page.goto(`${BASE}/wallet?tab=trade&view=hashprice`, { waitUntil: 'domcontentloaded' })
  await page.addStyleTag({ content: '.dev-warning-banner,.notification{display:none!important}' })
  await page.waitForSelector(waitFor, { timeout: 45_000 })
  await page.waitForTimeout(1800) // let the account and position reads land
}

const shots = []
async function shoot(page, name, { viewport = false } = {}) {
  const path = `${OUT}/${name}.png`
  if (viewport) await page.screenshot({ path })
  else await page.locator('[data-attention="trade-hashprice"]').screenshot({ path })
  shots.push(name)
  console.log(`  📸 ${name}`)
}

async function fillTicket(page, { long = false, size, margin } = {}) {
  if (long) await page.getByText('Long', { exact: true }).first().click()
  await page.getByLabel(/^Size/).fill(size)
  if (margin) await page.getByLabel(/^Margin/).fill(margin)
  else await page.getByRole('button', { name: 'Use suggested' }).click()
  await page.waitForTimeout(300)
}

/** Scenarios against the config AS COMMITTED (no factory anywhere). */
async function committedSet(context, theme, size) {
  world = baseWorld()
  let page = await preparePage(context, { theme })
  await land(page)
  await shoot(page, `readonly-market-${size}-${theme}`)
  await page.close()

  world = { ...baseWorld(), down: true }
  page = await preparePage(context, { theme })
  await land(page, '.hp-notice[role="alert"]')
  await shoot(page, `market-unreadable-${size}-${theme}`)
  await page.close()

  world = { ...baseWorld(), market: marketView({ ready: false, readings: 1n, fundingRate: 0n }) }
  page = await preparePage(context, { theme })
  await land(page)
  await shoot(page, `index-not-ready-${size}-${theme}`)
  await page.close()
}

/** Scenarios with the stand-in factory (posed — see the header). */
async function tradingSet(context, theme, size) {
  // First position: no account yet, no platform fee (the launch rate) ⇒ no fee line.
  world = baseWorld()
  let page = await preparePage(context, { theme })
  await land(page, 'form.hp-card')
  await shoot(page, `ticket-empty-${size}-${theme}`)
  await fillTicket(page, { size: '40' })
  await shoot(page, `ticket-no-fee-${size}-${theme}`)
  await page.close()

  // A live rate: the fee line, its allowance, and the total that includes both.
  world = { ...baseWorld(), feeBps: 50 }
  page = await preparePage(context, { theme })
  await land(page, 'form.hp-card')
  await fillTicket(page, { long: true, size: '40' })
  await shoot(page, `ticket-with-fee-${size}-${theme}`)
  await page.close()

  // An account with a balance and positions in each state; requests due in the queue.
  world = { ...baseWorld(), hasAccount: true, balance: 412_600_000_000_000_000n, positions: POSITIONS, market: marketView({ dueRequests: 2n }) }
  page = await preparePage(context, { theme })
  await land(page, '.hp-position')
  await shoot(page, `account-positions-${size}-${theme}`)
  await page.getByRole('button', { name: /^Request close of short position 41/ }).click()
  await page.waitForSelector('[role="dialog"]', { timeout: 10_000 })
  await page.waitForTimeout(500)
  await shoot(page, `sheet-close-${size}-${theme}`, { viewport: true })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
  await page.waitForSelector('[role="dialog"]', { timeout: 10_000 })
  await page.waitForTimeout(500)
  await shoot(page, `sheet-withdraw-${size}-${theme}`, { viewport: true })
  await page.close()

  // A market larger than the app pages through, where the account's own log cannot be read: the
  // list says it may be missing positions and one can be found by its number.
  world = { ...baseWorld(), hasAccount: true, balance: 412_600_000_000_000_000n, positions: POSITIONS.slice(0, 1), total: 900n, logsDown: true }
  page = await preparePage(context, { theme })
  await land(page, '.hp-find')
  await page.locator('.hp-find').scrollIntoViewIfNeeded()
  await shoot(page, `positions-partial-${size}-${theme}`)
  await page.close()

  // Wallet on another network: the switch is disclosed before the tap.
  world = { ...baseWorld() }
  page = await preparePage(context, { theme, walletChain: 80002 })
  await land(page, 'form.hp-card')
  await fillTicket(page, { size: '40' })
  await shoot(page, `ticket-wallet-elsewhere-${size}-${theme}`)
  await page.close()
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const server = await startStub()
  const browser = await chromium.launch()
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null
  const baseOrigin = new URL(BASE).origin

  for (const [sizeName, viewport] of [['desktop', DESKTOP], ['mobile', MOBILE]]) {
    for (const theme of ['light', 'dark']) {
      if (only && !only.test(`${sizeName}-${theme}`)) continue
      for (const [label, set, posed] of [['committed', committedSet, false], ['trading', tradingSet, true]]) {
        console.log(`— ${sizeName} / ${theme} / ${label}`)
        const context = await browser.newContext({ viewport })
        await context.route('**/*', async (route) => {
          const url = route.request().url()
          if (posed && /\/src\/config\/contracts\.js(\?|$)/.test(url)) {
            const res = await route.fetch()
            const body = await res.text()
            // Mordor's block is the one that names the market; the next empty factory key is its own.
            const at = body.indexOf(getAddress(MARKET))
            // The dev server re-prints the module, so the quote style is not the source's.
            const match = at < 0 ? null : /hashPerpAccountFactory:\s*(['"])\1/.exec(body.slice(at))
            if (!match) throw new Error('capture: could not pose the stand-in factory address')
            const hit = at + match.index
            return route.fulfill({ response: res, body: body.slice(0, hit) + `hashPerpAccountFactory: '${FACTORY}'` + body.slice(hit + match[0].length) })
          }
          if (url.startsWith(baseOrigin) || url.startsWith(RPC)) return route.continue()
          if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
          return route.abort()
        })
        try {
          await set(context, theme, sizeName)
        } catch (err) {
          console.error(`  retrying ${sizeName}/${theme}/${label} once:`, err.message)
          await set(context, theme, sizeName)
        }
        await context.close()
      }
    }
  }

  await browser.close()
  server.close()
  console.log(`\n${shots.length} shots → ${OUT}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
