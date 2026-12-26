import { useSyncExternalStore } from 'react'
import { onSeedChange, seedChangeCount } from '../lib/passkey/seedChange'

/** Re-renders when this browser switches encryption keys. For reads that depend on the key in use. */
export const useSeedRevision = () => useSyncExternalStore(onSeedChange, seedChangeCount)
