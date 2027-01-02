import { isFeatureEnabled } from '../../config/tenant'
import { isBackupAvailable } from '../../lib/backup/backupRegistry'
import ActionSheet from './ActionSheet'
import { passkeyKeyCopy } from './firstKeyCopy'

/**
 * Asked on a device where nothing published shows which encryption key the account uses (B-040). The
 * passkey makes the same key everywhere, so this cannot make a second one. What we cannot see is that
 * the member switched to another key on another device, and only they can say.
 */
export default function PasskeyKeyQuestion({ open, onClose, onUse }) {
  const copy = passkeyKeyCopy({ bitcoin: isFeatureEnabled('bitcoin'), backup: isBackupAvailable() })
  return (
    <ActionSheet open={open} onClose={onClose} title="Use the key your passkey makes?">
      <p className="action-sheet__text">
        Your passkey makes the same encryption key on every device. {copy.unknown}
      </p>
      <p className="action-sheet__text">
        If you switched to another key on a different device, restore that one under Encryption key phrase instead.{' '}
        {copy.otherKey}
      </p>
      <p className="action-sheet__text">
        {copy.holders} Removing the passkey from your account does not undo that.
      </p>
      <div className="key-actions">
        <button type="button" className="key-action-btn secondary" onClick={onClose}>
          I use another key
        </button>
        <button type="button" className="key-action-btn primary" onClick={onUse}>
          Use my passkey’s key
        </button>
      </div>
    </ActionSheet>
  )
}
