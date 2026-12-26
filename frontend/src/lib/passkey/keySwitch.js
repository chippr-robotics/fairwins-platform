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

const STILL_ON_ITS_WAY =
  'It can still go through. You will not see it while the other key is in use; do not send it again.'
const UNSETTLED = {
  pending: `A Bitcoin send has not confirmed. ${STILL_ON_ITS_WAY}`,
  unreadable: `We could not check whether your last Bitcoin send has confirmed. ${STILL_ON_ITS_WAY}`,
}

/**
 * Stop for a send that is not settled, unless the member was told about it and went on. No money is
 * at risk: each key has its own wallet records, and the network carries the send without us. The risk
 * is a member who cannot see the send, takes it for lost and pays twice. `accepted` lists the sends
 * they were told about, so one that appears later stops the switch again.
 */
async function requireSendsAccepted(account, accepted, deps) {
  const { state, txids } = await checkPendingSends({
    account,
    gateway: deps.gateway ?? createBitcoinGatewayClient(),
    store: deps.pendingSends ?? pendingSendStore(),
  })
  if (txids.every((id) => accepted.includes(id))) return
  const refusal = new KeySwitchRefused(UNSETTLED[state], `bitcoin-${state}`)
  refusal.sends = txids
  throw refusal
}

/**
 * @param {object} p `ref` comes from `listSavedKeys`; `acceptedSends` is the `sends` of a refusal the
 *   member read and went on from
 * @returns {Promise<{plan: object, chosen: {seedId: string, checks: object[]},
 *   current: {seedId: string, checks: object[]}|null, currentUnopened: boolean}>}
 */
export async function prepareKeySwitch({ account, credentialId, ref, acceptedSends = [], deps = {} }) {
  await requireSendsAccepted(account, acceptedSends, deps)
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

export async function applyKeySwitch({ plan, acceptedSends = [], deps = {} }) {
  await requireSendsAccepted(plan.account, acceptedSends, deps)
  try {
    applySwitch(plan, deps)
  } catch (err) {
    // A failed write may still have landed. Dropping keys costs one prompt; keeping them, a wrong wallet.
    if (err?.code === 'not-saved') announceSeedChange()
    throw err
  }
  announceSeedChange()
}
