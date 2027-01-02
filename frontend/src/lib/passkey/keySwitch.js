/**
 * Switch this browser, for one passkey, between the encryption keys it has saved (B-042).
 *
 * Two steps, one passkey prompt. `prepareKeySwitch` opens both keys and compares each with what the
 * account has published, changing nothing. After the member has read that, `registerThenSwitch`
 * registers the chosen key where other devices look (keyRegistration.js), and only once that is
 * confirmed does this browser switch. In that order a refusal, a rejection or a lost answer leaves this
 * browser as it was, and no device can open the earlier key unwarned after this one has moved on.
 * `applyKeySwitch` alone switches this browser only. It is for when registering is impossible or its
 * result unknown, and the member was told what other devices then do.
 */
import { applySwitch, KeySwitchRefused, planSwitch } from './prfKeys'
import { announceSeedChange } from './seedChange'
import { checkSeed, publicKeyOf } from './seedChecks'
import { offeredKeyUses } from './keyUses'
import { planRegistration, registerKey, registrationStore, rememberOpenedKeys } from './keyRegistration'
import { checkPendingSends, pendingSendStore } from '../bitcoin/pendingSends'
import { createBitcoinGatewayClient } from '../bitcoin/gatewayClient'

const NOT_SEEN = 'You will not see it while the other key is in use; do not send it again.'
const UNSETTLED = {
  pending: `A Bitcoin send has not confirmed. It can still go through. ${NOT_SEEN}`,
  unreadable: `We could not check whether an earlier Bitcoin send has confirmed. ${NOT_SEEN}`,
}

/**
 * Stop for a send that is not settled, unless the member was told about it and went on. No money is
 * at risk: each key has its own wallet records, and the network carries the send without us. The risk
 * is a member who cannot see the send, takes it for lost and pays twice. `accepted` lists the sends
 * they were told about, so one that appears later stops the switch again.
 */
async function requireSendsAccepted(account, accepted, deps) {
  // With neither the feature nor a gateway there is no Bitcoin wallet here, and nobody to ask.
  if (!offeredKeyUses().bitcoin) return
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
 *   current: {seedId: string, checks: object[]}|null, currentUnopened: boolean, publicKey: string,
 *   registration: object}>} `registration`: see `planRegistration`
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
    rememberOpenedKeys({ account, seeds: [chosen, current].filter(Boolean), store: deps.registrations ?? registrationStore(deps.storage) })
    return {
      plan,
      publicKey: publicKeyOf(chosen),
      registration: await planRegistration({ account, checks: chosenChecks, deps }),
      chosen: { seedId: plan.next.seedId, checks: chosenChecks },
      current: current && { seedId: plan.keep.seedId, checks: currentChecks },
      currentUnopened: Boolean(plan.expected) && !current,
    }
  } finally {
    chosen.fill(0)
    current?.fill(0)
  }
}

/**
 * One network per call. `registered` lists the chain ids done so far; the switch follows the last one.
 * @param {object} p `prepared` from `prepareKeySwitch`; `onRegistered(chainId)` runs as each is confirmed
 * @returns {Promise<{switched: boolean}>} false: another network is next
 * @throws {KeyRegistrationError} this browser has not switched
 */
export async function registerThenSwitch({ prepared, registered = [], acceptedSends = [], sendCalls, again = false, onRegistered, deps = {} }) {
  const { plan, publicKey, registration } = prepared
  // Before anything is sent: a refusal that comes after the registration would leave the two apart.
  await requireSendsAccepted(plan.account, acceptedSends, deps)
  const [target, ...later] = registration.targets.filter((t) => !registered.includes(t.chainId))
  if (target) {
    await registerKey({ account: plan.account, target, seedId: plan.next.seedId, publicKey, sendCalls, again, deps })
    onRegistered?.(target.chainId)
    if (later.length > 0) return { switched: false }
  }
  await applyKeySwitch({ plan, acceptedSends, deps })
  return { switched: true }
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
