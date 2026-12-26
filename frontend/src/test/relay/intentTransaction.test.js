/**
 * B-054: the transaction a member sends for an unanswered request must be byte for byte the one the
 * gateway would hand its engine, or the two would not share a nonce in the way that matters.
 */
import { describe, it, expect } from 'vitest'
import { ACTIONS } from '../../../../services/relay-gateway/src/intent/intentTypes.js'
import { intentTransaction } from '../../lib/relay/sentIntent'

let n = 1
const b32 = () => '0x' + (n++).toString(16).padStart(64, '0')
const address = () => '0x' + (n++).toString(16).padStart(40, '0')

const signer = address()
const params = {
  wagerId: '7', winner: address(), opponent: address(), arbitrator: address(), token: address(),
  creatorStake: '11', opponentStake: '12', acceptDeadline: '13', resolveDeadline: '14', resolutionType: 2,
  conditionId: b32(), creatorIsYes: true, metadataHash: b32(), metadataUri: 'ipfs://x', termsVersionHash: b32(),
  claimCodeSig: '0x1234', role: b32(), tier: 3, acceptedTermsHash: b32(), voucherId: '9', pool: address(),
  proposalId: b32(), entries: [{ winner: address(), amount: '5' }], index: '1', recipient: address(),
  buyIn: '15', maxMembers: 4, thresholdBips: 5000, commitment: b32(), callsign: 'abc', salt: b32(),
  newCallsign: 'def', callsignHash: b32(), newOwner: address(),
}

describe('intentTransaction', () => {
  it.each(Object.keys(ACTIONS))('%s matches the gateway calldata', (action) => {
    const def = ACTIONS[action]
    const intent = {
      action,
      chainId: 137,
      targetContract: address(),
      params: { ...params, ...(def.actorField ? { [def.actorField]: signer } : {}) },
      signature: '0xabcd',
      validAfter: 0,
      validBefore: 99,
      uniquenessMarker: b32(),
      ...(def.intentClass === 'payment'
        ? { authorization: { from: signer, value: '5', validAfter: '0', validBefore: '99', nonce: b32(), v: 27, r: b32(), s: b32() } }
        : {}),
    }
    // The gateway encodes coerced values.
    const big = (v) => BigInt(v)
    const gatewayParams = {
      ...intent.params,
      ...Object.fromEntries(['wagerId', 'creatorStake', 'opponentStake', 'acceptDeadline', 'resolveDeadline', 'resolutionType', 'tier', 'voucherId', 'index', 'buyIn', 'maxMembers', 'thresholdBips'].map((k) => [k, big(params[k])])),
      entries: params.entries.map((e) => ({ winner: e.winner, amount: big(e.amount) })),
    }
    const gatewayIntent = {
      ...intent,
      validAfter: 0n,
      validBefore: 99n,
      ...(intent.authorization ? { authorization: { ...intent.authorization, value: 5n, validAfter: 0n, validBefore: 99n } } : {}),
    }
    expect(intentTransaction(intent)).toEqual({
      to: intent.targetContract,
      data: def.encode(gatewayParams, signer, gatewayIntent),
    })
  })
})
