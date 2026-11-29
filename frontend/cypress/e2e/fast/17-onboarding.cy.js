// =============================================================================
// 17-onboarding.cy.js
// Fast-tier E2E tests for the landing / welcome entry points (ONB-01..ONB-03)
//
// The old popup welcome tutorial (OnboardingTutorial via DevelopmentWarningModal)
// has been removed — the site now loads straight to the landing page, which
// provides the context new users need.
// =============================================================================

describe('Onboarding', () => {
  beforeEach(() => {
    cy.clearLocalStorage()
    cy.clearCookies()
    /*
     * cy.clearAllSessionStorage(), NOT cy.window().then(win => win.sessionStorage.clear()).
     *
     * This hook runs before any cy.visit, so there is no application window to reach — the
     * cy.window() it used to call timed out every time, taking the whole spec with it. Cypress's
     * own command clears session storage across origins without needing a loaded page.
     */
    cy.clearAllSessionStorage()
  })

  // ---------------------------------------------------------------------------
  // ONB-01: Landing page loads
  // ---------------------------------------------------------------------------
  /*
   * `/?stay=1` is the app's OWN escape hatch (LandingRoute: "Escape hatches, both honoured for the
   * rest of the tab session"), not a test-only trapdoor — which is why this uses it rather than
   * fighting the redirect.
   *
   * The redirect is real and fires even with no wallet: LandingRoute treats a `connecting` /
   * `reconnecting` wagmi status as a returning member, and wagmi's reconnect-on-mount passes
   * through that status on every load. So a visitor who has acknowledged the entry gate is
   * forwarded to the app before the landing page can be asserted on.
   *
   * Not `acknowledgeEntryGate: false`, which would also stop the redirect: it stops it by leaving
   * the entry gate UNACKNOWLEDGED, and the gate's overlay then covers the hero this test is about.
   * One overlay traded for another.
   */
  it('[ONB-01] Landing page loads', () => {
    cy.visit('/?stay=1')
    cy.get('body', { timeout: 10000 }).should('be.visible')

    // The landing page should show the hero section.
    cy.get('.landing-page, .hero-section', { timeout: 10000 })
      .should('be.visible')

    // Verify the headline is rendered.
    cy.get('.hero-headline, h1', { timeout: 5000 })
      .should('be.visible')
      .invoke('text')
      .should('not.be.empty')
  })

  // ---------------------------------------------------------------------------
  // ONB-02: Member sign in from landing page
  // ---------------------------------------------------------------------------
  // Same escape hatch as ONB-01, for the same reason.
  it('[ONB-02] Member sign in from landing page', () => {
    cy.visit('/?stay=1')
    cy.get('body', { timeout: 10000 }).should('be.visible')

    /*
     * The platform is invite-only (spec 117), so the landing page has no sign-up and no
     * "Launch App": its primary action is "Request access", and members who already hold an
     * invitation use the hero's "Member sign in" link. That link is the landing page's way into
     * the app, so it is what this test follows.
     *
     * Scoped to `#hero` because Header.jsx renders its own app links (desktop bar and mobile
     * menu, one of them display:none at each width); an unscoped match picked a hidden one at
     * 390px and failed for a reason unrelated to the landing page.
     */
    cy.get('#hero .landing-signin', { timeout: 10000 })
      .should('be.visible')
      .and('contain.text', 'Member sign in')
      .click()

    /*
     * Sign in lands on whichever surface `landingViewPreference` resolves, and there are
     * exactly two: HOME_ITEM.to ('/app') and PORTFOLIO_PATH ('/wallet?tab=account&view=portfolio'),
     * chosen by device width (mobile -> Home, larger -> Portfolio) unless Preferences overrides it.
     * This spec runs at BOTH viewport profiles, so it accepts either, and nothing else.
     */
    cy.url({ timeout: 10000 })
      .should('match', /(\/app$|\/wallet\?tab=account&view=portfolio$)/)
  })

  // ---------------------------------------------------------------------------
  // ONB-03: Welcome view without wallet
  // ---------------------------------------------------------------------------
  // PENDING (#1019): asserts `.welcome-view` at /fairwins, which renders HomeScreen; those classes live in Dashboard.jsx. Decide what the no-wallet state should show.
  it.skip('[ONB-03] Welcome view without wallet', () => {
    cy.visit('/fairwins')
    cy.get('body', { timeout: 10000 }).should('be.visible')

    // Without a wallet, the WelcomeView should render.
    cy.get('.welcome-view, .welcome-hero', { timeout: 10000 })
      .should('be.visible')

    // Verify the "Connect Wallet" button is present.
    cy.get('.welcome-connect-btn, button')
      .contains(/connect wallet/i)
      .should('be.visible')

    // Verify the "How it works" steps section.
    cy.get('.welcome-steps, .welcome-steps-grid', { timeout: 5000 })
      .should('be.visible')

    // Verify resolution methods section.
    cy.get('.welcome-resolution, .welcome-resolution-grid', { timeout: 5000 })
      .should('be.visible')
  })
})
