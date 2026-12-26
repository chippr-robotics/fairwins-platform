/**
 * Spec-035 intent type definitions — the ONE place where the EIP-712 structs
 * (specs/035-intent-based-payments/contracts/intent-eip712-schemas.md) and the
 * signer-attributed entrypoint ABI (…/withsig-entrypoints.md) live.
 *
 * Everything else (verification, encoding, tests, docs) derives from this module so a
 * spec-035 schema change is a one-file edit.
 *
 * Notes / recorded assumptions:
 * - The struct set below mirrors the DEPLOYED contracts (contracts/wagers/WagerRegistryIntents.sol,
 *   contracts/access/MembershipManager.sol) — the on-chain typehashes are authoritative. This
 *   includes fields the schemas doc elided: AcceptWagerIntent carries `paymentNonce` (it is a
 *   money-in intent — the "common trailing fields" rule), CreateWagerIntent's "…" is the full
 *   CreateArgs layout, and DeclareWinnerIntent backs declareWinnerWithSig.
 * - Per data-model.md, for the `payment` class `uniquenessMarker` IS the EIP-3009 nonce; we also
 *   require the intent-struct replay nonce to equal it (client signs both legs with one marker),
 *   which keeps the request shape to a single `uniquenessMarker` field.
 */
import { ethers } from 'ethers'
/*
 * Struct definitions come from @fairwins/intent-types (spec 075, FR-024/FR-025) — the SAME module
 * the frontend signs with, so signer and verifier cannot disagree.
 *
 * This file previously carried its own copy of INTENT_TYPES and of the EIP-3009
 * ReceiveWithAuthorization table, kept in step with the frontend by hand. That held for 26 of 27
 * structs: `InvalidateNonce` existed in contracts/upgradeable/SignerIntentBase.sol and in the
 * frontend and was ABSENT here, so a relayed invalidateNonce was an unknown action at this gateway.
 *
 * The package is authored Node-resolvable (extensioned imports + an explicit `exports` map)
 * precisely so this service can import it; the frontend's copy never could be imported here.
 */
import { CONTRACT_DOMAINS, INTENT_TYPES, RECEIVE_WITH_AUTHORIZATION_TYPES } from '@fairwins/intent-types'

// ---------------------------------------------------------------------------
// EIP-712 domains (per verifying contract; chainId + verifyingContract added at runtime)
// ---------------------------------------------------------------------------
//
// CONTRACT_DOMAINS was a local literal here until spec 075's follow-up: the same five name/version
// pairs also lived in the frontend and in the claim-code signer, with nothing tying any copy to the
// Solidity. The domain separator is half of the EIP-712 digest, so a drifted domain is exactly as
// fatal as a drifted struct — a signature that verifies nowhere — and it had no gate at all.
// It now comes from the package and is asserted against each contract's own `__EIP712_init(...)`
// arguments by test/intent/TypehashParity.test.js.
//
// Re-exported so verify.js and the tests keep importing domains from this module.
export { CONTRACT_DOMAINS, INTENT_TYPES, RECEIVE_WITH_AUTHORIZATION_TYPES }
import { ENTRYPOINT_ABI, EMPTY_AUTH, REPEATABLE_ACTIONS, entrypointCall } from '@fairwins/intent-types/entrypoints'
import { GatewayError } from '../errors.js'


// ---------------------------------------------------------------------------
// Signer-attributed entrypoint ABI and arguments: @fairwins/intent-types/entrypoints (B-054)
// ---------------------------------------------------------------------------

export { ENTRYPOINT_ABI, EMPTY_AUTH, REPEATABLE_ACTIONS }
export const entrypointInterface = new ethers.Interface(ENTRYPOINT_ABI)

// ---------------------------------------------------------------------------
// Action registry: canonical action name → class, contract, struct, encoder
// ---------------------------------------------------------------------------
//
// `actorField` is the struct field that MUST equal the recovered signer (spec 035:
// "an actor address field that MUST equal the recovered signer").
// `params` lists the client-supplied action parameters (everything else is derived).
// `buildMessage` produces the EIP-712 message we verify the signature against.
// `encode` produces the calldata handed to the engine; the arguments come from the shared
// `entrypointCall`, which the app also uses when a member sends a signed request themselves.

const encodeFor = (action) => (params, signer, intent) => {
  const { functionName, args } = entrypointCall(action, params, signer, intent)
  return entrypointInterface.encodeFunctionData(functionName, args)
}

function withSigAction({ contract, typeName, actorField, paramNames }) {
  return {
    intentClass: 'signer-attributed',
    contract,
    typeName,
    actorField,
    paramNames,
    buildMessage: (params, signer, intent) => {
      const msg = {}
      for (const f of INTENT_TYPES[typeName]) {
        if (f.name === actorField) msg[f.name] = signer
        else if (f.name === 'nonce') msg[f.name] = intent.uniquenessMarker
        else if (f.name === 'validAfter') msg[f.name] = intent.validAfter
        else if (f.name === 'validBefore') msg[f.name] = intent.validBefore
        else msg[f.name] = params[f.name]
      }
      return msg
    },
  }
}

function withAuthAction({ contract, typeName, actorField, paramNames }) {
  return {
    intentClass: 'payment',
    contract,
    typeName,
    actorField,
    paramNames,
    buildMessage: (params, signer, intent) => {
      const msg = {}
      for (const f of INTENT_TYPES[typeName]) {
        if (f.name === actorField) msg[f.name] = signer
        else if (f.name === 'nonce') msg[f.name] = intent.uniquenessMarker
        else if (f.name === 'paymentNonce') msg[f.name] = intent.authorization.nonce
        else if (f.name === 'validAfter') msg[f.name] = intent.validAfter
        else if (f.name === 'validBefore') msg[f.name] = intent.validBefore
        else msg[f.name] = params[f.name]
      }
      return msg
    },
  }
}

// ---- Tier-2 pool action helpers (spec 035/036) ----------------------------
//
// The domain/target SPLIT: a pool signer-attributed action TARGETS the factory (`contract`, pinned +
// engine-whitelisted) but its EIP-712 signature is verified under the CLONE's domain
// (`domainContract: 'wagerPool'`, `verifyingContractParam: 'pool'`). `provenanceParam: 'pool'` tells
// verify.js to eth_call factory.poolAddressToId(pool) != 0 before trusting a dynamic clone address.
// `pool` is a calldata + domain input, NOT an EIP-712 struct field, so buildMessage never emits it.

function poolBuildMessage(typeName, actorField) {
  return (params, signer, intent) => {
    const msg = {}
    for (const f of INTENT_TYPES[typeName]) {
      if (f.name === actorField) msg[f.name] = signer
      else if (f.name === 'nonce') msg[f.name] = intent.uniquenessMarker
      else if (f.name === 'validAfter') msg[f.name] = intent.validAfter
      else if (f.name === 'validBefore') msg[f.name] = intent.validBefore
      else msg[f.name] = params[f.name]
    }
    return msg
  }
}

/**
 * A pool signer-attributed forwarder: verified under the clone domain, submitted via the factory.
 * `extraParams` are the client params beyond `pool` (e.g. proposalId, entries, index).
 */
function poolSigAction({ typeName, actorField, extraParams = [], verifyParams }) {
  return {
    intentClass: 'signer-attributed',
    contract: 'wagerPoolFactory',
    domainContract: 'wagerPool',
    verifyingContractParam: 'pool',
    provenanceParam: 'pool',
    typeName,
    actorField,
    paramNames: ['pool', ...extraParams],
    verifyParams,
    buildMessage: poolBuildMessage(typeName, actorField),
  }
}

export const ACTIONS = {
  // ---- WagerRegistry, no-stake ----
  claimPayout: withSigAction({
    contract: 'wagerRegistry', typeName: 'ClaimPayoutIntent', actorField: 'claimant',
    paramNames: ['wagerId'],
  }),
  claimRefund: withSigAction({
    contract: 'wagerRegistry', typeName: 'ClaimRefundIntent', actorField: 'actor',
    paramNames: ['wagerId'],
  }),
  declareDraw: withSigAction({
    contract: 'wagerRegistry', typeName: 'DeclareDrawIntent', actorField: 'actor',
    paramNames: ['wagerId'],
  }),
  revokeDraw: withSigAction({
    contract: 'wagerRegistry', typeName: 'RevokeDrawIntent', actorField: 'actor',
    paramNames: ['wagerId'],
  }),
  cancelOpen: withSigAction({
    contract: 'wagerRegistry', typeName: 'CancelOpenIntent', actorField: 'actor',
    paramNames: ['wagerId'],
  }),
  declineWager: withSigAction({
    contract: 'wagerRegistry', typeName: 'DeclineIntent', actorField: 'actor',
    paramNames: ['wagerId'],
  }),
  declareWinner: withSigAction({
    contract: 'wagerRegistry', typeName: 'DeclareWinnerIntent', actorField: 'actor',
    paramNames: ['wagerId', 'winner'],
  }),

  // ---- WagerRegistry, money-in (payment class) ----
  createWager: withAuthAction({
    contract: 'wagerRegistry', typeName: 'CreateWagerIntent', actorField: 'creator',
    paramNames: [
      'opponent', 'arbitrator', 'token', 'creatorStake', 'opponentStake', 'acceptDeadline',
      'resolveDeadline', 'resolutionType', 'conditionId', 'creatorIsYes', 'metadataHash',
      'metadataUri', 'termsVersionHash',
    ],
  }),
  acceptWager: withAuthAction({
    contract: 'wagerRegistry', typeName: 'AcceptWagerIntent', actorField: 'taker',
    paramNames: ['wagerId'],
  }),
  acceptOpenWager: withAuthAction({
    contract: 'wagerRegistry', typeName: 'AcceptWagerIntent', actorField: 'taker',
    paramNames: ['wagerId', 'claimCodeSig'],
  }),

  // ---- MembershipManager ----
  purchaseTier: withAuthAction({
    contract: 'membershipManager', typeName: 'PurchaseTierIntent', actorField: 'member',
    paramNames: ['role', 'tier', 'acceptedTermsHash'],
  }),
  upgradeTier: withAuthAction({
    contract: 'membershipManager', typeName: 'UpgradeTierIntent', actorField: 'member',
    paramNames: ['role', 'tier', 'acceptedTermsHash'],
  }),
  extendMembership: withAuthAction({
    contract: 'membershipManager', typeName: 'ExtendMembershipIntent', actorField: 'member',
    paramNames: ['role'],
  }),
  redeemVoucher: withSigAction({
    contract: 'membershipManager', typeName: 'RedeemVoucherIntent', actorField: 'redeemer',
    paramNames: ['voucherId', 'acceptedTermsHash'],
  }),

  // ---- Tier-2 group pools (spec 035/036) ----
  // Signer-attributed: verified under the clone domain, forwarded through the whitelisted factory.
  poolCloseJoining: poolSigAction({ typeName: 'CloseJoining', actorField: 'creator' }),
  poolCancel: poolSigAction({ typeName: 'Cancel', actorField: 'creator' }),
  poolRefund: poolSigAction({ typeName: 'Refund', actorField: 'member' }),
  poolApprove: poolSigAction({
    typeName: 'ApproveOutcome', actorField: 'member',
    extraParams: ['proposalId'],
  }),
  poolProposeOutcome: poolSigAction({
    // proposalId is signed in the struct; entries is the calldata preimage the contract re-hashes.
    typeName: 'ProposeOutcome', actorField: 'creator',
    extraParams: ['entries', 'proposalId'],
    // The signed proposalId MUST be the hash of the revealed matrix (the contract asserts the same),
    // so a mismatched pair is rejected before the engine wastes a submission.
    verifyParams: (p) => {
      const got = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ['tuple(address winner,uint256 amount)[]'],
          [p.entries.map((e) => ({ winner: e.winner, amount: e.amount }))]
        )
      )
      if (got.toLowerCase() !== String(p.proposalId).toLowerCase()) {
        throw new GatewayError(400, 'param_binding_mismatch', 'proposalId must equal keccak256(entries)')
      }
    },
  }),
  poolClaim: poolSigAction({
    typeName: 'ClaimShare', actorField: 'winner',
    extraParams: ['entries', 'index', 'recipient'],
  }),

  // createPool is verified under the FACTORY's own domain (no clone exists yet); attributed to `creator`.
  poolCreate: {
    intentClass: 'signer-attributed',
    contract: 'wagerPoolFactory',
    domainContract: 'wagerPoolFactory',
    typeName: 'CreatePool',
    actorField: 'creator',
    paramNames: ['token', 'buyIn', 'maxMembers', 'thresholdBips', 'acceptDeadline', 'resolveDeadline'],
    buildMessage: poolBuildMessage('CreatePool', 'creator'),
  },

  // Payment (EIP-3009): attribution comes SOLELY from the token authorization — no separate intent
  // struct. `authOnly` skips the intent-leg recovery; `authToParam: 'pool'` binds the money to the
  // clone (not the factory). The token enforces to == caller (the clone) so a relayer can't redirect.
  poolJoin: {
    intentClass: 'payment',
    contract: 'wagerPoolFactory',
    authOnly: true,
    authToParam: 'pool',
    provenanceParam: 'pool',
    paramNames: ['pool'],
  },

  // ---- Callsign registry (spec 054) — signer-attributed; owner == recovered signer ----
  callsignCommit: withSigAction({
    contract: 'callsignRegistry', typeName: 'CommitCallsignIntent', actorField: 'owner',
    paramNames: ['commitment'],
  }),
  callsignRegister: withSigAction({
    contract: 'callsignRegistry', typeName: 'RegisterCallsignIntent', actorField: 'owner',
    paramNames: ['callsign', 'salt'],
  }),
  callsignChange: withSigAction({
    contract: 'callsignRegistry', typeName: 'ChangeCallsignIntent', actorField: 'owner',
    paramNames: ['newCallsign', 'salt'],
  }),
  callsignRelease: withSigAction({
    contract: 'callsignRegistry', typeName: 'ReleaseCallsignIntent', actorField: 'owner',
    paramNames: ['callsignHash'],
  }),
  callsignRequestRepoint: withSigAction({
    contract: 'callsignRegistry', typeName: 'RequestRepointIntent', actorField: 'owner',
    paramNames: ['callsignHash', 'newOwner'],
  }),
  callsignCancelRepoint: withSigAction({
    contract: 'callsignRegistry', typeName: 'CancelRepointIntent', actorField: 'owner',
    paramNames: ['callsignHash'],
  }),
}

for (const [name, def] of Object.entries(ACTIONS)) def.encode = encodeFor(name)

/** Allowed action names per target contract key — the version-pinned allow-list (FR-025). */
export function actionsForContract(contractKey) {
  return Object.entries(ACTIONS)
    .filter(([, a]) => a.contract === contractKey)
    .map(([name]) => name)
}

/** Single-type EIP-712 `types` object for an action's intent struct. */
export function typesFor(action) {
  const def = ACTIONS[action]
  return { [def.typeName]: INTENT_TYPES[def.typeName] }
}
