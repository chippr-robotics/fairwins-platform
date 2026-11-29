import { useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import WalletButton from './wallet/WalletButton'
import ThemeToggle from './ui/ThemeToggle'
import NotificationBell from './notifications/NotificationBell'
import NetworkCrawler from './fairwins/NetworkCrawler'
import { useNavDrawer } from '../contexts/NavDrawerContext.js'
import { useIsMobile } from '../hooks/useMediaQuery'
import { resolveLandingPath } from '../utils/landingViewPreference'
import './Header.css'

// The public landing page's sections (spec 117). Invite-only: the way into the
// app from here is "Member sign in", never a sign-up or "Launch App".
const LANDING_SECTIONS = [
  ['custody', 'Custody'],
  ['platform', 'Payments'],
  ['controls', 'Controls'],
  ['integrate', 'API'],
  ['request-access', 'Request access'],
]

function Header({ hideWalletButton = false, appMode = false }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { open: openNavDrawer, isOpen: navDrawerOpen, available: navDrawerAvailable } = useNavDrawer()
  const isMobile = useIsMobile()
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [logoError, setLogoError] = useState(false)
  const launchApp = () => navigate(resolveLandingPath(isMobile))

  // In app mode the clover logo is the site menu button — it opens the global
  // navigation drawer ("us"). On the landing pages (no drawer provider) it keeps
  // its classic "return home" behaviour.
  const handleLogoClick = () => {
    if (appMode && navDrawerAvailable) {
      openNavDrawer()
    } else {
      navigate(appMode ? '/app' : '/')
    }
  }

  const toggleMenu = () => {
    setIsMenuOpen(!isMenuOpen)
  }

  const closeMenu = () => {
    setIsMenuOpen(false)
  }

  const scrollToSection = (sectionId) => {
    closeMenu()

    if (location.pathname === '/') {
      const element = document.getElementById(sectionId)
      if (element) {
        element.scrollIntoView({ behavior: 'smooth' })
      }
    } else {
      navigate(`/#${sectionId}`)
    }
  }

  const handleLogoError = () => {
    setLogoError(true)
  }

  return (
    <header className="site-header" role="banner">
      <div className="header-container">
        {/* Logo Section — in app mode this is the site menu button. */}
        <button
          type="button"
          className="header-logo"
          onClick={handleLogoClick}
          aria-label={appMode && navDrawerAvailable ? 'Open menu' : 'FairWins home'}
          aria-controls={appMode && navDrawerAvailable ? 'app-nav-drawer' : undefined}
          aria-expanded={appMode && navDrawerAvailable ? navDrawerOpen : undefined}
        >
          {!logoError ? (
            <img
              src="/assets/fairwins_no-text_logo.svg"
              alt="FairWins"
              className="header-logo-image"
              width="48"
              height="48"
              onError={handleLogoError}
            />
          ) : (
            <span className="header-logo-text">FairWins</span>
          )}
        </button>

        {/* Desktop Navigation — landing page only. In app mode, the left nav
            drawer (opened via the logo button above) is the sole source of
            navigation; a duplicate "Dashboard"/"My Account" pair here was
            redundant and its active-state highlighting didn't track the
            current view correctly. */}
        {!appMode && (
          <nav className="header-nav desktop-nav" aria-label="Main navigation">
            {LANDING_SECTIONS.map(([id, label]) => (
              <button key={id} onClick={() => scrollToSection(id)} className="nav-link nav-button">
                {label}
              </button>
            ))}
            <button onClick={launchApp} className="nav-link nav-button">
              Member sign in
            </button>
          </nav>
        )}

        {/* Wallet Connection Section */}
        <div className="header-actions">
          {appMode && <ThemeToggle />}
          {/* Spec 012: single unread indicator — renders null when
              disconnected or outside the WagerActivityProvider. */}
          {appMode && <NotificationBell />}
          {!hideWalletButton && (
            <WalletButton
                theme="dark"
              />
          )}

          {/* Mobile Menu Toggle - landing page only; app mode uses wallet menu for nav */}
          {!appMode && (
            <button
              className="mobile-menu-toggle"
              onClick={toggleMenu}
              aria-label="Toggle navigation menu"
              aria-expanded={isMenuOpen}
            >
              <span className={`hamburger ${isMenuOpen ? 'open' : ''}`}>
                <span></span>
                <span></span>
                <span></span>
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Subtle deployed-networks ticker (landing/marketing pages only). */}
      {!appMode && <NetworkCrawler />}

      {/* Mobile Navigation - landing page only */}
      {!appMode && (
        <nav
          className={`mobile-nav ${isMenuOpen ? 'open' : ''}`}
          aria-label="Mobile navigation"
        >
          {LANDING_SECTIONS.map(([id, label]) => (
            <button key={id} onClick={() => scrollToSection(id)} className="mobile-nav-link">
              {label}
            </button>
          ))}
          <button
            onClick={() => {
              launchApp()
              closeMenu()
            }}
            className="mobile-nav-link"
          >
            Member sign in
          </button>
        </nav>
      )}
    </header>
  )
}

export default Header
