import { useNavigate } from 'react-router-dom'
import Header from './Header'
import Footer from './Footer'
import { tenantBrand, tenantLinks } from '../config/tenant'
import { useIsMobile } from '../hooks/useMediaQuery'
import { resolveLandingPath } from '../utils/landingViewPreference'
import RequestAccessForm from './landing/RequestAccessForm'
import './LandingPage.css'

/*
 * The public front page (spec 117 FR-004 / FR-008).
 *
 * Written for institutional digital asset teams, and invite-only: there is no
 * sign-up anywhere on it. The one call to action is "Request access"; members
 * who already hold an invitation have a plain "Member sign in" link.
 *
 * Copy rules this page keeps, because the readers are doing due diligence:
 *   - Every capability named here exists in the product today. Nothing on the
 *     roadmap is described as shipped.
 *   - No assurance claim is made about our own contracts (gated by
 *     src/test/claims/noUnsupportedAuditClaims.test.js); the due-diligence
 *     section states that no external firm has reviewed them.
 *   - The tenant's name comes from the manifest, never a literal (spec 072).
 *   - Integration is "the <tenant> API". Nothing here describes how it is
 *     hosted or what sits behind it.
 */

const CUSTODY = [
  {
    title: 'Policy-governed vaults',
    body:
      'Multisig vaults on Safe, with an on-chain policy guard. Rules are evaluated in order and the first match governs; '
      + 'a transaction that matches no rule is denied. Approvals are checked on chain against the current owner set, so '
      + 'a departed signer stops counting the moment they are removed.',
  },
  {
    title: 'No upgrade key over policy',
    body:
      'The policy guard is deliberately not upgradeable. Nobody, including the platform operator, can change what a '
      + 'vault enforces. A vault adopts a new guard version only through its own threshold approval.',
  },
  {
    title: 'One vault, every network',
    body:
      'A vault is created at the same address on each network it will live on, from one flow. Its approval queue reads '
      + 'every network at once, and a network that cannot be read is named, never shown as empty.',
  },
  {
    title: 'Hardware cold storage',
    body:
      'Ledger and Trezor accounts sit beside the vaults. Every signature is confirmed on the device screen, and the '
      + 'platform stores only the public address and derivation path, never key material.',
  },
]

const CONTROLS = [
  {
    title: 'Screening before value moves',
    body:
      'Every counterparty address is checked against the sanctions oracle and the stablecoin issuers’ own freeze lists '
      + 'on each network where they are published. It shows as clear only when every list answered; a list that did not '
      + 'answer is reported as such, not as a pass.',
  },
  {
    title: 'Fees disclosed, and capped',
    body:
      'Each platform fee is set in one on-chain fee router with a hard cap per service. The live rate is shown before '
      + 'signature and travels with the transaction as a ceiling, so a client is never charged more than they saw.',
  },
  {
    title: 'A least-privilege operations console',
    body:
      'Administration is split into separate role-gated tools. Every write names one network and checks the authority '
      + 'held on the contract that will enforce it. No control acts on several networks at once.',
  },
  {
    title: 'Readings you can rely on',
    body:
      'Balances and estate totals come from the chains themselves. A source that cannot be read shows as unreadable and '
      + 'any total it is missing from is marked partial. A failed read never becomes a zero.',
  },
]

const MODULES = [
  { title: 'Peer-to-peer wagers', body: 'Escrowed two-party agreements settled from external oracles.' },
  { title: 'Group and funding pools', body: 'Shared escrows with member-approved payouts or pull-based refunds.' },
  { title: 'Prediction markets', body: 'Order flow to Polymarket, signed by the client’s own wallet.' },
  { title: 'Yield', body: 'Third-party lending vaults and liquid staking, withdrawable at any time.' },
  { title: 'Swaps and bridging', body: 'Per-network DEX execution and Across bridging with no platform custody in flight.' },
  { title: 'Collectibles', body: 'NFT holdings with floor prices, listed through OpenSea.' },
]

const ACCESS_STEPS = [
  { title: 'Request access', body: 'Tell us who you are and what you are evaluating.' },
  { title: 'Conversation', body: 'We follow up by email to understand scope, networks and controls.' },
  { title: 'Invitation', body: 'Access is by single-use invitation, tied to your organisation.' },
  { title: 'Your deployment', body: 'A branded instance on its own isolated contract deployment.' },
]

function scrollToRequest() {
  const el = document.getElementById('request-access')
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function CardGrid({ items, className = '' }) {
  return (
    <div className={`lp-grid ${className}`}>
      {items.map((item) => (
        <article key={item.title} className="lp-card">
          <h3>{item.title}</h3>
          <p>{item.body}</p>
        </article>
      ))}
    </div>
  )
}

function LandingPage() {
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const brand = tenantBrand()
  const { support } = tenantLinks()
  const name = brand.displayName

  const signIn = () => navigate(resolveLandingPath(isMobile))

  return (
    <div className="landing-page">
      <Header hideWalletButton={true} />

      <main>
        <section className="lp-hero" id="hero" aria-labelledby="lp-hero-title">
          <div className="lp-container lp-hero-inner">
            <div className="lp-hero-copy">
              <p className="lp-eyebrow">Invite-only · Institutional digital asset platform</p>
              <h1 id="lp-hero-title" className="hero-headline">
                Self-custody digital assets, with the controls your institution already requires.
              </h1>
              <p className="lp-lede">
                {name} gives digital asset teams policy-governed custody, stablecoin payments and a
                multi-network portfolio on keys your institution and your clients hold. {name} never
                takes custody of funds. Deploy it under your own brand, on your own isolated
                contracts, and integrate through the {name} API.
              </p>
              <div className="lp-actions">
                <button type="button" className="lp-btn-primary" onClick={scrollToRequest}>
                  Request access
                </button>
                <button type="button" className="lp-btn-link landing-signin" onClick={signIn}>
                  Member sign in
                </button>
              </div>
            </div>

            <figure className="lp-policy" aria-label="Example vault policy">
              <figcaption className="lp-policy-head">
                <span>Treasury vault</span>
                <span className="lp-policy-tag">Example policy</span>
              </figcaption>
              <ol className="lp-policy-rules">
                <li>
                  <span className="lp-rule-scope">Up to 50,000 USDC to approved counterparties</span>
                  <span className="lp-rule-need">2 of 3 operations</span>
                </li>
                <li>
                  <span className="lp-rule-scope">Above 50,000 USDC</span>
                  <span className="lp-rule-need">3 of 3, incl. head of treasury</span>
                </li>
                <li className="lp-rule-deny">
                  <span className="lp-rule-scope">Anything else</span>
                  <span className="lp-rule-need">Denied</span>
                </li>
              </ol>
              <p className="lp-policy-foot">Enforced on chain. First matching rule governs.</p>
            </figure>
          </div>
        </section>

        <section className="lp-section" id="custody" aria-labelledby="lp-custody-title">
          <div className="lp-container">
            <header className="lp-section-head">
              <p className="lp-eyebrow">Custody</p>
              <h2 id="lp-custody-title">Custody-grade control, without handing over the keys</h2>
              <p>
                Keys stay with your institution and your clients. What protects them is policy
                enforced by contract, not a promise from an operator.
              </p>
            </header>
            <CardGrid items={CUSTODY} />
          </div>
        </section>

        <section className="lp-section lp-section-alt" id="platform" aria-labelledby="lp-platform-title">
          <div className="lp-container">
            <header className="lp-section-head">
              <p className="lp-eyebrow">Payments and portfolio</p>
              <h2 id="lp-platform-title">Move and see every asset from one place</h2>
            </header>
            <div className="lp-split">
              <article className="lp-card lp-card-wide">
                <h3>Payments and settlement</h3>
                <p>
                  Stablecoin transfers and payment requests, with an address book shared across the
                  platform. Where a network supports it, network fees can be sponsored, so a recipient
                  settles in USDC without holding a gas token. When a client pays the fee themselves,
                  the confirmation says so.
                </p>
              </article>
              <article className="lp-card lp-card-wide">
                <h3>Multi-network portfolio</h3>
                <p>
                  Ethereum, Optimism, Base, Arbitrum, Polygon, Ethereum Classic and Bitcoin in one
                  view, with an activity ledger and exportable statements. Each network is read
                  independently, so one outage is named rather than hiding the rest.
                </p>
              </article>
            </div>
          </div>
        </section>

        <section className="lp-section" id="controls" aria-labelledby="lp-controls-title">
          <div className="lp-container">
            <header className="lp-section-head">
              <p className="lp-eyebrow">Institutional controls</p>
              <h2 id="lp-controls-title">Built to be reviewed</h2>
              <p>
                Compliance and risk teams see the same facts the platform acts on, stated the same
                way every time.
              </p>
            </header>
            <CardGrid items={CONTROLS} />
          </div>
        </section>

        <section className="lp-section lp-section-alt" id="integrate" aria-labelledby="lp-integrate-title">
          <div className="lp-container lp-split">
            <div>
              <p className="lp-eyebrow">Integration</p>
              <h2 id="lp-integrate-title">The {name} API</h2>
              <p>
                Connect your own systems through the {name} API. Access is granted by a token the
                account holder signs, scoped to what it may read and build, and limited in time.
                Nothing on the API signs or moves value: a transaction it prepares still needs the
                holder&apos;s own signature.
              </p>
            </div>
            <div>
              <p className="lp-eyebrow">White-label</p>
              <h2>Your brand, your deployment</h2>
              <p>
                Each institution runs a branded instance from one configuration: identity, theme,
                domain, networks and feature set. Where assets and administration must be yours
                alone, your instance runs on its own contract deployment, separate from every other.
              </p>
            </div>
          </div>
        </section>

        <section className="lp-section" id="modules" aria-labelledby="lp-modules-title">
          <div className="lp-container">
            <header className="lp-section-head">
              <p className="lp-eyebrow">Optional modules</p>
              <h2 id="lp-modules-title">Switch on what your product needs</h2>
              <p>
                Beyond custody, payments and portfolio, each of these can be turned on or off per
                deployment.
              </p>
            </header>
            <CardGrid items={MODULES} className="lp-grid-compact" />
          </div>
        </section>

        <section className="lp-section lp-section-alt" id="diligence" aria-labelledby="lp-diligence-title">
          <div className="lp-container">
            <div className="lp-narrow">
              <p className="lp-eyebrow">Due diligence</p>
              <h2 id="lp-diligence-title">What you can verify yourself</h2>
              <p>
                The smart contracts and the application are open source, and every deployed address is
                published, so your team can read exactly what runs.
                The {name} contracts have not been audited by an external firm.
                Third-party components they build on, such as Safe and OpenZeppelin, carry their own audits.
              </p>
            </div>
          </div>
        </section>

        <section className="lp-section lp-request" id="request-access" aria-labelledby="lp-request-title">
          <div className="lp-container lp-split">
            <div>
              <p className="lp-eyebrow">Access</p>
              <h2 id="lp-request-title">Request access</h2>
              <p>
                {name} is available by invitation. Tell us about your organisation and we will be in
                touch.
              </p>
              <ol className="lp-steps">
                {ACCESS_STEPS.map((step, i) => (
                  <li key={step.title}>
                    <span className="lp-step-num" aria-hidden="true">{i + 1}</span>
                    <span>
                      <strong>{step.title}.</strong> {step.body}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <RequestAccessForm to={support.email} displayName={name} />
          </div>
        </section>
      </main>

      <Footer />
    </div>
  )
}

export default LandingPage
