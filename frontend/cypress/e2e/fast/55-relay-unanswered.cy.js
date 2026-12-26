// =============================================================================
// 55-relay-unanswered.cy.js
// A relayed request that gets no answer (B-054): unknown, never sent twice, then settled.
//
// NO CHAIN and no relayer: both are intercepted. The POST is held past the app's 15 s budget, so
// the timeout is the real one. Nothing is sent from the wallet and nothing here costs anything;
// "Send it from my wallet" and "Cancel it" cost the member gas and are not driven in this tier.
// The action is a creator cancelling a pool: one button, no form, the same seam as every other.
//
// Checklist: RU-01
// =============================================================================
import { Interface } from 'ethers'

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const POOL = '0x00000000000000000000000000000000000000aa'
const DIALOG = '[data-testid="relay-decision"]'
const CANCEL = '[data-testid="cancel-pool"]'
const NOTICE = '[data-testid="pool-notice"]'

const reads = new Interface([
  'function state() view returns (uint8)',
  'function buyIn() view returns (uint256)',
  'function token() view returns (address)',
  'function memberCount() view returns (uint32)',
  'function maxMembers() view returns (uint32)',
  'function thresholdBips() view returns (uint16)',
  'function acceptDeadline() view returns (uint64)',
  'function creator() view returns (address)',
  'function frozenDenominator() view returns (uint32)',
  'function closedAt() view returns (uint64)',
  'function resolveDeadline() view returns (uint64)',
  'function currentProposalId() view returns (bytes32)',
  'function hasJoined(address) view returns (bool)',
  'function refunded(address) view returns (bool)',
  'function authorizationState(address,bytes32) view returns (bool)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
])

// A used nonce alone proves nothing (cancelling uses it too): the app reads this event to know.
const EXECUTED = new Interface(['event IntentNonceUsed(address indexed signer, bytes32 indexed nonce)']).getEvent(
  'IntentNonceUsed'
).topicHash
const STANDING = '[data-testid="unsettled-notice"]'

/** `world.used` is the one fact that changes: the chain records that the request took effect. */
function answer(world, { method, params, id }) {
  const ok = (result) => ({ jsonrpc: '2.0', id, result })
  const now = Math.floor(Date.now() / 1000)
  if (method === 'eth_chainId') return ok('0x539')
  if (method === 'eth_blockNumber') return ok('0x10')
  if (method === 'eth_getBlockByNumber') {
    return ok({ number: '0x10', timestamp: `0x${now.toString(16)}`, hash: `0x${'1'.repeat(64)}`, transactions: [] })
  }
  if (method === 'eth_getLogs') {
    const [topic0, signer, nonce] = params[0].topics || []
    if (!world.used || topic0 !== EXECUTED) return ok([])
    const hash = `0x${'2'.repeat(64)}`
    const log = { address: POOL, topics: [topic0, signer, nonce], data: '0x', blockNumber: '0x10' }
    return ok([{ ...log, blockHash: hash, transactionHash: hash, transactionIndex: '0x0', logIndex: '0x0', removed: false }])
  }
  if (method === 'eth_sendTransaction' || method === 'eth_sendRawTransaction') world.walletSends += 1
  if (method !== 'eth_call') return ok('0x')
  let call
  try {
    call = reads.parseTransaction({ data: params[0].data })
  } catch {
    call = null
  }
  if (!call) return ok('0x')
  const value = {
    state: world.used ? 3 : 0,
    buyIn: 5000000n,
    token: '0xbc4D54AE49ED9C6075770CD6acA930A728dcf526',
    memberCount: 1,
    maxMembers: 5,
    thresholdBips: 6000,
    acceptDeadline: now + 86400,
    creator: ACCOUNT,
    frozenDenominator: 0,
    closedAt: 0,
    resolveDeadline: now + 172800,
    currentProposalId: `0x${'0'.repeat(64)}`,
    hasJoined: false,
    refunded: false,
    authorizationState: world.used,
    decimals: 6,
    symbol: 'USDC',
  }[call.name]
  return ok(reads.encodeFunctionResult(call.name, [value]))
}

describe('A relayed request with no answer (B-054)', () => {
  let world

  beforeEach(() => {
    world = { posts: 0, used: false, walletSends: 0 }
    cy.clearLocalStorage()
    cy.intercept('https://api.coingecko.com/**', { statusCode: 200, body: {} })
    cy.intercept({ method: 'POST', url: /^http:\/\/(localhost|127\.0\.0\.1):8545/ }, (req) => {
      const { body } = req
      req.reply({ statusCode: 200, body: Array.isArray(body) ? body.map((b) => answer(world, b)) : answer(world, body) })
    })
    cy.intercept('GET', 'http://localhost:8899/status', {
      body: { status: 'ok', killSwitch: false, chains: { 1337: { rpc: 'up' } } },
    })
    // Held past the app's budget: the request may have arrived, and no answer comes back.
    cy.intercept('POST', 'http://localhost:8899/v1/intents', (req) => {
      world.posts += 1
      req.reply({ delay: 30000, statusCode: 200, body: {} })
    })
    cy.intercept('GET', 'http://localhost:8899/v1/intents/lookup/**', { body: { state: 'unknown' } })
    cy.mockWeb3Provider({ account: ACCOUNT })
  })

  const openPool = () => {
    cy.visit(`/pools/${POOL}`)
    cy.get('.wallet-connect-button, button[aria-label="Connect Wallet"]', { timeout: 20000 }).should('exist')
    cy.get('body').then(($body) => {
      if (!$body.find('.connect-modal__option').length) {
        cy.get('.wallet-connect-button, button[aria-label="Connect Wallet"]').first().click()
      }
    })
    cy.selectInjectedConnector()
    cy.get(CANCEL, { timeout: 30000 }).should('be.visible')
  }

  it('[RU-01] says unknown, not failed; sends nothing a second time; settles from the chain', () => {
    openPool()
    cy.get(CANCEL).click()

    // Past the 15 s post budget and the automatic checks.
    cy.get('[data-testid="relay-progress"]', { timeout: 30000 }).should('contain.text', 'Checking whether your request was sent')
    cy.get(DIALOG, { timeout: 40000 })
      .should('be.visible')
      .and('contain.text', 'request to cancel the pool was sent on')
      .invoke('text')
      .should('not.match', /failed|nothing happened/i)
    cy.focused().should('have.attr', 'data-testid', 'relay-decision-check-button')
    cy.a11yScan({ context: DIALOG, label: 'unanswered request' })

    cy.get('[data-testid="relay-decision-stop-button"]').scrollIntoView().click()
    cy.get(DIALOG).should('not.exist')
    cy.get(NOTICE).should('contain.text', 'can still go through')
    cy.a11yScan({ context: '.pool-page', label: 'pool page with an unconfirmed request' })
    // The standing notice: a way back that does not depend on the button that made the request.
    cy.get(STANDING).should('contain.text', 'A request is not confirmed yet').and('contain.text', 'Cancel pool')
    cy.a11yScan({ context: STANDING, label: 'standing unconfirmed request' })

    // The way back: the same button asks about the same request and signs nothing new.
    cy.get(CANCEL).click()
    cy.get(DIALOG, { timeout: 40000 }).should('be.visible')
    cy.then(() => expect(world.posts, 'requests posted').to.equal(1))

    cy.then(() => {
      world.used = true
    })
    cy.get('[data-testid="relay-decision-check-button"]').click()
    cy.get(DIALOG).should('not.exist')
    cy.get('[data-testid="pool-state"]', { timeout: 20000 }).should('contain.text', 'Cancel')
    cy.get(NOTICE).should('not.exist')
    cy.get(STANDING).should('not.exist')
    cy.then(() => {
      expect(world.posts, 'requests posted').to.equal(1)
      expect(world.walletSends, 'transactions from the wallet').to.equal(0)
    })
  })
})
