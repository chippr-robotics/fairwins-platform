/**
 * One sweep at a time for one recovered account on one chain, across this browser's tabs and windows
 * (spec 062, B-121).
 *
 * Two tabs can both find nothing open and then both sign: a record written by one is seen by the other only
 * if it looks afterwards. Under this lock the look and the signatures are one step.
 *
 * It covers this browser only. A browser without Web Locks gets no lock, and then the look alone stands
 * between two tabs, as before.
 */
export class SweepBusy extends Error {
  constructor() {
    super(
      'Another transfer from this account is under way in this browser, maybe in another tab or window. ' +
        'Nothing has been sent from here. Wait until that one has finished, then check balances again.',
    )
    this.name = 'SweepBusy'
  }
}

/**
 * Run `work` while no other tab can. Never waits for the lock: a sweep that starts later than the member's
 * tap would act on a screen they have left.
 * @throws {SweepBusy} when it is taken. `work` has not run
 */
export async function withSweepLock({ account, chainId, locks = globalThis.navigator?.locks }, work) {
  if (!locks?.request) return work()
  let started = false
  const run = () => {
    started = true
    return work()
  }
  try {
    return await locks.request(`fairwins:legacy-sweep:${String(account).toLowerCase()}:${Number(chainId)}`, { ifAvailable: true }, (lock) => {
      if (!lock) throw new SweepBusy()
      return run()
    })
  } catch (e) {
    // The browser keeps locks from this page (storage is blocked), which is the same as having none.
    if (!started && e?.name === 'SecurityError') return run()
    throw e
  }
}
