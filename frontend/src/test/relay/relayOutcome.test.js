import { describe, it, expect } from 'vitest'
import { throwUnlessSettled, RELAY_PENDING_MESSAGE, RELAY_EXPIRED_MESSAGE } from '../../hooks/relayOutcome'
import { isIncompleteOutcome } from '../../lib/chains/receiptOutcome'

const thrown = (result) => {
  try {
    throwUnlessSettled(result)
  } catch (e) {
    return e
  }
  return null
}

describe('throwUnlessSettled (B-054)', () => {
  it('lets only a settled answer through to the success path', () => {
    const done = { via: 'relay', txHash: '0x1' }
    expect(throwUnlessSettled(done)).toBe(done)
    const own = { via: 'self-submit', txHash: '0x2' }
    expect(throwUnlessSettled(own)).toBe(own)
  })

  it('pending and expired are unresolved: not a success, not a failure', () => {
    for (const [status, message] of [['pending', RELAY_PENDING_MESSAGE], ['expired', RELAY_EXPIRED_MESSAGE]]) {
      const e = thrown({ via: 'relay', status })
      expect(e.message).toBe(message)
      expect(isIncompleteOutcome(e)).toBe(true)
      expect(e.message).not.toMatch(/failed/i)
    }
  })

  it('passes an error on unchanged', () => {
    const error = new Error('refused')
    expect(thrown({ via: 'relay', error })).toBe(error)
  })
})
