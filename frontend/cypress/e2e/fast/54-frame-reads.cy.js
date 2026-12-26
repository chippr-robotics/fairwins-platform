// =============================================================================
// 54-frame-reads.cy.js
// Fast-tier E2E for spec 126 US3 — `frame-reads.partial-result` in the coverage
// matrix: what a member is told when an EIP-8141 (type 6) transaction fails after
// part of it took effect.
//
// NO CHAIN, and none could serve: no network the app runs on emits type 6 yet, so
// the receipt and transaction are the recorded fixtures the unit tests use. The
// journey is a wrap on Polygon — a plain signer write through `waitForReceipt`,
// which is the seam every classic rail shares.
// =============================================================================

import { PARTIAL, MISSING_FRAME_DATA } from '../../../src/test/fixtures/frameTransactions'

const TEST_ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const WRAP_URL = '/wallet?tab=trade&view=wrap'
const POLYGON_RPC = 'https://polygon-bor-rpc.publicnode.com'
const ONE_ETHER = `0x${'0'.repeat(48)}0de0b6b3a7640000`

/** Polygon's RPC rails (both rungs, issue #1463), answering with one fixture's transaction. */
function stubPolygon(frameCase) {
  const answers = {
    eth_chainId: '0x89',
    net_version: '137',
    eth_blockNumber: '0x20',
    eth_getBalance: '0x56bc75e2d63100000',
    eth_gasPrice: '0x3b9aca00',
    eth_maxPriorityFeePerGas: '0x3b9aca00',
    eth_estimateGas: '0xc350',
    eth_getTransactionCount: '0x0',
    eth_call: ONE_ETHER,
    eth_sendTransaction: frameCase.hash,
    eth_getTransactionReceipt: frameCase.receipt,
    eth_getTransactionByHash: frameCase.transaction,
  }
  cy.intercept({ method: 'POST', url: /polygon-bor-rpc\.publicnode\.com|polygon\.drpc\.org/ }, (req) => {
    const one = ({ method, id }) => ({ jsonrpc: '2.0', id, result: answers[method] ?? null })
    req.reply({ statusCode: 200, body: Array.isArray(req.body) ? req.body.map(one) : one(req.body || {}) })
  }).as('polygonRpc')
}

function wrapOnPolygon(frameCase) {
  stubPolygon(frameCase)
  // The mock wallet forwards what it does not answer itself — the send included — to `rpcUrl`.
  cy.mockWeb3Provider({ account: TEST_ACCOUNT, preAuthorized: true, networkId: 137, rpcUrl: POLYGON_RPC })
  cy.visit(WRAP_URL)
  cy.get('#pt-wrap-amount', { timeout: 15000 }).type('0.5')
  // The submit, not the "Wrap POL → WPOL" direction choice above it, which starts the same way.
  cy.contains('button.pt-btn-primary', /^Wrap /).should('be.enabled').click()
}

/** Nothing on the surface may say nothing happened, claim success, or offer the send again. */
function assertNoRetryOffered() {
  cy.get('.pt-form').within(() => {
    cy.contains(/nothing (was|has)/i).should('not.exist')
    cy.contains(/try again(?!\.)|retry/i).should('not.exist')
    cy.contains(/^Wrapped /).should('not.exist')
    cy.get('#pt-wrap-amount').should('have.value', '')
    cy.contains('button.pt-btn-primary', /^Wrap /).should('be.disabled')
  })
}

describe('Frame transactions — honest results (spec 126)', () => {
  beforeEach(() => {
    cy.clearLocalStorage()
    cy.clearCookies()
  })

  it('[FR-01] frame-reads.partial-result — says which step went through, and offers no retry', () => {
    wrapOnPolygon(PARTIAL)
    cy.contains(
      '[role="alert"]',
      'Part of this transaction went through. Step 3 of 4 succeeded; step 4 of 4 failed.',
      { timeout: 30000 },
    ).should('be.visible')
    assertNoRetryOffered()
    cy.a11yScan({ context: '.pt-form', label: 'wrap — partial frame transaction' })
  })

  it('[FR-02] says it could not tell when the frame results are missing', () => {
    wrapOnPolygon(MISSING_FRAME_DATA)
    cy.contains('[role="alert"]', 'We could not tell which parts took effect.', { timeout: 30000 }).should(
      'be.visible',
    )
    assertNoRetryOffered()
    cy.a11yScan({ context: '.pt-form', label: 'wrap — unresolved frame transaction' })
  })
})
