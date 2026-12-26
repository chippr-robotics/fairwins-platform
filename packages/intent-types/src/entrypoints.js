/**
 * The relay entrypoints: which contract function carries each signed intent, and its arguments.
 *
 * Here, and not in the gateway, because two parties build this call: the relay gateway for its
 * engine, and the app when a member sends the SAME signed request from their own wallet after the
 * relayer gave no answer (B-054). The signature and nonce are identical either way, so the contract
 * lets only one of the two take effect. Pure data and pure functions; values are passed through, so
 * each consumer coerces them for its own ABI encoder.
 */

const AUTH_TUPLE = '(uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)'
const CREATE_ARGS_TUPLE =
  '(address opponent,address arbitrator,address token,uint128 creatorStake,uint128 opponentStake,uint64 acceptDeadline,uint64 resolveDeadline,uint8 resolutionType,bytes32 conditionId,bool creatorIsYes,bytes32 metadataHash,string metadataUri,bytes32 termsVersionHash,bytes32 paymentNonce)'
// Tier-2 pool tuples: WagerPoolFactory.CreatePoolParams and WagerPool.PayoutEntry[].
const POOL_CREATE_PARAMS_TUPLE =
  '(address token,uint256 buyIn,uint32 maxMembers,uint16 thresholdBips,uint64 acceptDeadline,uint64 resolveDeadline)'
const POOL_ENTRIES_TUPLE = '(address winner,uint256 amount)[]'

export const ENTRYPOINT_ABI = [
  // WagerRegistry — no-stake …WithSig twins
  'function claimPayoutWithSig(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function claimRefundWithSig(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function declareDrawWithSig(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function revokeDrawWithSig(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function cancelOpenWithSig(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function declineWagerWithSig(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function declareWinnerWithSig(uint256 wagerId, address winner, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  // WagerRegistry — money-in …WithAuthorization twins (EIP-3009 pull attributed to signer)
  `function createWagerWithAuthorization(${CREATE_ARGS_TUPLE} args, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes intentSig, ${AUTH_TUPLE} stakeAuth, ${AUTH_TUPLE} feeAuth) returns (uint256)`,
  `function acceptWagerWithAuthorization(uint256 wagerId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes intentSig, ${AUTH_TUPLE} stakeAuth, ${AUTH_TUPLE} feeAuth)`,
  `function acceptOpenWagerWithAuthorization(uint256 wagerId, address signer, bytes claimCodeSig, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes intentSig, ${AUTH_TUPLE} stakeAuth, ${AUTH_TUPLE} feeAuth)`,
  // MembershipManager
  `function purchaseTierWithAuthorization(bytes32 role, uint8 tier, bytes32 termsHash, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes intentSig, ${AUTH_TUPLE} priceAuth, ${AUTH_TUPLE} feeAuth)`,
  `function upgradeTierWithAuthorization(bytes32 role, uint8 tier, bytes32 termsHash, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes intentSig, ${AUTH_TUPLE} priceAuth, ${AUTH_TUPLE} feeAuth)`,
  `function extendMembershipWithAuthorization(bytes32 role, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes intentSig, ${AUTH_TUPLE} priceAuth, ${AUTH_TUPLE} feeAuth)`,
  'function redeemVoucherWithSig(uint256 voucherId, bytes32 termsHash, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  // WagerPoolFactory — Tier-2 forwarders (route a clone's twin through the whitelisted factory).
  // Each checks poolAddressToId[pool] != 0 on-chain, then calls the clone twin (pure pass-through).
  `function createPoolWithSig(${POOL_CREATE_PARAMS_TUPLE} p, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig) returns (uint256, address)`,
  `function joinWithAuthorizationFor(address pool, address from, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)`,
  'function closeJoiningWithSigFor(address pool, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function cancelWithSigFor(address pool, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  `function proposeOutcomeWithSigFor(address pool, ${POOL_ENTRIES_TUPLE} entries, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)`,
  'function approveWithSigFor(address pool, bytes32 proposalId, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  `function claimWithSigFor(address pool, ${POOL_ENTRIES_TUPLE} entries, uint256 index, address recipient, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)`,
  'function refundWithSigFor(address pool, address signer, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  // CallsignRegistry (spec 054) — signer-attributed twins (owner == signer)
  'function commitWithSig(address owner, bytes32 commitment, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function registerWithSig(address owner, string callsign, bytes32 salt, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function changeCallsignWithSig(address owner, string newCallsign, bytes32 salt, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function releaseWithSig(address owner, bytes32 callsignHash, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function requestRepointWithSig(address owner, bytes32 callsignHash, address newOwner, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
  'function cancelRepointWithSig(address owner, bytes32 callsignHash, bytes32 nonce, uint256 validAfter, uint256 validBefore, bytes sig)',
]

const ZERO_BYTES32 = '0x' + '00'.repeat(32)

/** Zeroed ERC3009Auth tuple — feeAuth is "ignored/empty" when fee-netting is off (spec 035). */
export const EMPTY_AUTH = {
  value: 0n,
  validAfter: 0n,
  validBefore: 0n,
  nonce: ZERO_BYTES32,
  v: 0,
  r: ZERO_BYTES32,
  s: ZERO_BYTES32,
}

const authTuple = (a) => [a.value, a.validAfter, a.validBefore, a.nonce, a.v, a.r, a.s]
const stakeAuthOf = (i) => authTuple(i.authorization)
const feeAuthOf = (i) => authTuple(i.feeAuthorization ?? EMPTY_AUTH)
/** `signer, nonce, validAfter, validBefore` — the run every twin takes. */
const who = (signer, i) => [signer, i.uniquenessMarker, i.validAfter, i.validBefore]
const signed = (signer, i) => [...who(signer, i), i.signature]
const paid = (signer, i) => [...who(signer, i), i.signature, stakeAuthOf(i), feeAuthOf(i)]
const wager = (p, signer, i) => [p.wagerId, ...signed(signer, i)]
/** Callsign twins take the owner first. */
const owned = (signer, i, ...args) => [signer, ...args, i.uniquenessMarker, i.validAfter, i.validBefore, i.signature]
const tierArgs = (p, signer, i) => [p.role, p.tier, p.acceptedTermsHash, ...paid(signer, i)]
const pool = (p, signer, i, ...args) => [p.pool, ...args, ...signed(signer, i)]

/** action -> [function name, argument builder] */
const CALLS = {
  claimPayout: ['claimPayoutWithSig', wager],
  claimRefund: ['claimRefundWithSig', wager],
  declareDraw: ['declareDrawWithSig', wager],
  revokeDraw: ['revokeDrawWithSig', wager],
  cancelOpen: ['cancelOpenWithSig', wager],
  declineWager: ['declineWagerWithSig', wager],
  declareWinner: ['declareWinnerWithSig', (p, signer, i) => [p.wagerId, p.winner, ...signed(signer, i)]],
  createWager: ['createWagerWithAuthorization', (p, signer, i) => [
    [
      p.opponent, p.arbitrator, p.token, p.creatorStake, p.opponentStake,
      p.acceptDeadline, p.resolveDeadline, p.resolutionType, p.conditionId,
      p.creatorIsYes, p.metadataHash, p.metadataUri, p.termsVersionHash,
      i.authorization.nonce, // paymentNonce — asserted on-chain against stakeAuth.nonce
    ],
    ...paid(signer, i),
  ]],
  acceptWager: ['acceptWagerWithAuthorization', (p, signer, i) => [p.wagerId, ...paid(signer, i)]],
  acceptOpenWager: ['acceptOpenWagerWithAuthorization', (p, signer, i) => [
    p.wagerId, signer, p.claimCodeSig, i.uniquenessMarker, i.validAfter, i.validBefore,
    i.signature, stakeAuthOf(i), feeAuthOf(i),
  ]],
  purchaseTier: ['purchaseTierWithAuthorization', tierArgs],
  upgradeTier: ['upgradeTierWithAuthorization', tierArgs],
  extendMembership: ['extendMembershipWithAuthorization', (p, signer, i) => [p.role, ...paid(signer, i)]],
  redeemVoucher: ['redeemVoucherWithSig', (p, signer, i) => [p.voucherId, p.acceptedTermsHash, ...signed(signer, i)]],
  poolCloseJoining: ['closeJoiningWithSigFor', pool],
  poolCancel: ['cancelWithSigFor', pool],
  poolRefund: ['refundWithSigFor', pool],
  poolApprove: ['approveWithSigFor', (p, signer, i) => pool(p, signer, i, p.proposalId)],
  poolProposeOutcome: ['proposeOutcomeWithSigFor', (p, signer, i) => pool(p, signer, i, p.entries)],
  poolClaim: ['claimWithSigFor', (p, signer, i) => pool(p, signer, i, p.entries, p.index, p.recipient)],
  poolCreate: ['createPoolWithSig', (p, signer, i) => [
    [p.token, p.buyIn, p.maxMembers, p.thresholdBips, p.acceptDeadline, p.resolveDeadline],
    ...signed(signer, i),
  ]],
  poolJoin: ['joinWithAuthorizationFor', (p, signer, { authorization: a }) => [
    p.pool, a.from, a.value, a.validAfter, a.validBefore, a.nonce, a.v, a.r, a.s,
  ]],
  callsignCommit: ['commitWithSig', (p, signer, i) => owned(signer, i, p.commitment)],
  callsignRegister: ['registerWithSig', (p, signer, i) => owned(signer, i, p.callsign, p.salt)],
  callsignChange: ['changeCallsignWithSig', (p, signer, i) => owned(signer, i, p.newCallsign, p.salt)],
  callsignRelease: ['releaseWithSig', (p, signer, i) => owned(signer, i, p.callsignHash)],
  callsignRequestRepoint: ['requestRepointWithSig', (p, signer, i) => owned(signer, i, p.callsignHash, p.newOwner)],
  callsignCancelRepoint: ['cancelRepointWithSig', (p, signer, i) => owned(signer, i, p.callsignHash)],
}

/**
 * @param {string} action
 * @param {object} params - the action parameters
 * @param {string} signer - the acting address
 * @param {object} intent - { uniquenessMarker, validAfter, validBefore, signature, authorization? }
 * @returns {{functionName: string, args: unknown[]}}
 */
export function entrypointCall(action, params, signer, intent) {
  const call = CALLS[action]
  if (!call) throw new Error(`no relay entrypoint for action '${action}'`)
  const [functionName, build] = call
  return { functionName, args: build(params, signer, intent) }
}

/** The actions that have an entrypoint. */
export const ENTRYPOINT_ACTIONS = Object.freeze(Object.keys(CALLS))

/**
 * Actions where a SECOND, separately signed or self-submitted transaction would also succeed: a
 * second wager, a second pool, a second paid membership period. Every other action reverts or
 * changes nothing the second time, because of what the contract checks. Classify a new action here.
 */
export const REPEATABLE_ACTIONS = Object.freeze(['createWager', 'extendMembership', 'poolCreate'])
