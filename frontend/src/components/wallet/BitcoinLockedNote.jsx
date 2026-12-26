import { Link } from 'react-router-dom'

/** Shown where Bitcoin would be, after an encryption key switch and until the new key's wallet is opened. */
export default function BitcoinLockedNote({ className }) {
  return (
    <p className={className} role="note">
      Your Bitcoin is not shown here. This browser now uses another encryption key, and its wallet has not been opened
      yet. Under <Link to="/wallet?tab=settings">Settings</Link>, choose Receive Bitcoin and unlock it with your passkey.
    </p>
  )
}
