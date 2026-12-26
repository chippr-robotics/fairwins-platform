/**
 * Switch this browser, for one passkey, between the encryption keys it has saved (B-042).
 *
 * Two steps, one passkey prompt. `prepareKeySwitch` opens both keys and compares each with what the
 * account has published, changing nothing. `applyKeySwitch` runs after the member has read that. A
 * switch is local: it sends no transaction and never touches the key registered on chain.
 */
import { applySwitch, KeySwitchRefused, planSwitch } from './prfKeys'
import { announceSeedChange } from './seedChange'
import { checkSeed } from './seedChecks'
import { checkPendingSends, pendingSendStore } from '../bitcoin/pendingSends'
import { createBitcoinGatewayClient } from '../bitcoin/gatewayClient'

const PENDING = {
  pending:
    'A Bitcoin send from this browser has not confirmed yet. Switching closes that wallet, so wait until the send ' +
    'confirms, then try again. Nothing was changed.',
  unreadable:
    'We could not check whether your last Bitcoin send has confirmed, so nothing was changed. Try again in a moment.',
}

async function requireNoPendingSend(account, deps) {
  const store = deps.pendingSends ?? pendingSendStore()
  const gateway = deps.gateway ?? createBitcoinGatewayClient()
  const state = await checkPendingSends({ account, gateway, store })
  // Read once more after the answers: another tab may have started a send while we waited.
  const refuse = state === 'none' && store.list(account).length > 0 ? 'pending' : state
  if (refuse !== 'none') throw new KeySwitchRefused(PENDING[refuse], `bitcoin-${refuse}`)
}

/**
 * @param {object} p `ref` comes from `listSavedKeys`
 * @returns {Promise<{plan: object, chosen: {seedId: string, checks: object[]},
 *   current: {seedId: string, checks: object[]}|null, currentUnopened: boolean}>}
 */
export async function prepareKeySwitch({ account, credentialId, ref, deps = {} }) {
  await requireNoPendingSend(account, deps)
  const { chosen, current, plan } = await planSwitch({ account, credentialId, ref, deps })
  const check = deps.checkSeed ?? checkSeed
  try {
    const [chosenChecks, currentChecks] = await Promise.all([
      check({ account, seed: chosen }),
      current && check({ account, seed: current }),
    ])
    return {
      plan,
      chosen: { seedId: plan.next.seedId, checks: chosenChecks },
      current: current && { seedId: plan.keep.seedId, checks: currentChecks },
      currentUnopened: Boolean(plan.expected) && !current,
    }
  } finally {
    chosen.fill(0)
    current?.fill(0)
  }
}

export async function applyKeySwitch({ plan, deps = {} }) {
  await requireNoPendingSend(plan.account, deps)
  try {
    applySwitch(plan, deps)
  } catch (err) {
    // A failed write may still have landed. Dropping keys costs one prompt; keeping them, a wrong wallet.
    if (err?.code === 'not-saved') announceSeedChange()
    throw err
  }
  announceSeedChange()
}
