import { Link } from 'react-router-dom'

/**
 * Shown where Bitcoin would be, when the addresses saved here are not known to be of the encryption key
 * in use: after a switch, or an old list with more than one key saved. Opening the wallet settles it.
 */
export default function BitcoinLockedNote({ className }) {
  return (
    <p className={className} role="note">
      Your Bitcoin is not shown here. Unlock your Bitcoin wallet first, so that FairWins shows the one of the encryption
      key in use. Under <Link to="/wallet?tab=settings">Settings</Link>, choose Receive Bitcoin and unlock it with your
      passkey.
    </p>
  )
}
