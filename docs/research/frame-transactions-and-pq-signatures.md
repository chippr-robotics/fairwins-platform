# Frame transactions and post-quantum signatures: signing-surface readiness

**Status**: Investigation, input to a `/speckit-specify`. Reserves no spec number and commits to no requirements.
**Date**: 2026-12-25
**Scope**: What EIP-8141 (frame transactions, type `0x06`) and leanSPHINCS change for every place FairWins
signs, verifies or reads a transaction, on Ethereum, on Ethereum Classic and on the chains between.

## 1. Conclusions

1. **Do the encryption fix first. It needs no fork.** For members who use a wallet key, the X-Wing and backup
   keys are derived from an ECDSA signature. Whoever recovers the ECDSA key recovers them too, so ADR-003's
   harvest-now-decrypt-later protection does not hold for those members (§5.1). Data written today is what is at
   risk.
2. **Retiring an ECDSA key is not a transaction-type change.** An account that moves to a leanSPHINCS key can
   send any call, but it cannot sign a single FairWins *message*: intents, EIP-3009, orders, API grants and Verify
   all stop working (§5.2). Meanwhile our off-chain verifiers keep accepting the retired key (§5.3).
3. **Protect is the surface closest to ready.** Approvals are `approveHash` calls, and calls survive the move.
   fukuii has already run an unmodified Safe v1.4.1 with leanSPHINCS owners on a devnet (§5.5).
4. **Frames do not replace our paymaster on the public network.** Public nodes relay a frame transaction only if
   the sender pays for itself. Sponsorship needs a private route to a block producer (§5.4).
5. **Do not ship leanSPHINCS signing yet.** Its repository says it is under audit and not for production, and the
   scheme's sizes changed between the last two devnets. Build against interfaces, and pin versions (§2).
6. **Ethereum and ETC will differ on what a retired key means.** The ETC design work so far excludes a
   global EIP-8151. A retired key would therefore stay valid in every ETC contract that calls `ecrecover`, including ours (§3).

## 2. What is pinned, and how firm it is

| Item | Version read | State |
| :-- | :-- | :-- |
| EIP-8141 | EIPs `master`, 2026-12-25 | Draft. *Scheduled* for Hegotá in EIP-8081; no activation date on any network |
| EIP-7851 (turns an account's ECDSA key off) | same | Draft. Listed as *Declined* in EIP-8081, yet EIP-8141 `requires` it |
| EIP-8151 (`ecRecover` honours that) | same | Draft, *Considered* |
| EIP-8565 (per-signature exception to 8151) | same | Draft. Required by 8141, absent from EIP-8081 |
| execution-apis #907 (read shapes, fill, simulate results) | `a268a20`, 2026-12-17 | Open. Matches hegota-devnet-1 |
| execution-apis #894 (`eth_simulateFrameTransaction`) | `e76658d`, 2026-09-22 | Open. Written for an **older envelope** than #907 |
| leanSPHINCS | `27c690a` (the commit EIP-8141 pins) | "Under audit, do not use in production". Reference signer is Python |
| fukuii | branch `hegota-devnet-1`, `d3e71bf`, 2026-12-24 | Implements both PRs at the commits above. Not on its `staging` branch |

Three consequences:

- **EIP-8081 and EIP-8141 contradict each other on 7851.** One will change. Any account-migration design depends on
  which, so none should be finalised yet.
- **#894's prose and example must not be used as a fixture.** Its example decodes with a separate signature list
  and three fee fields. The current envelope has proof frames and two.
- **#907's JSON fixtures are good for shape, not for cryptography.** They are devnet-0 recordings re-encoded by hand;
  the recorded `hash` and secp256k1 proof no longer match the contents. Use the EIP's
  `transaction-hash-vectors.json` instead: an independent encoder written for this investigation reproduces all 12
  valid vectors.

leanSPHINCS changed between devnets, so stored keys and signatures must carry their exact version:

| | hegota-devnet-0 (`e03316d`) | hegota-devnet-1 (`27c690a`) |
| :-- | :-- | :-- |
| Public key | 36 bytes | 40 bytes |
| Signature | 5,646 bytes | 6,772 bytes |
| On-chain key identifier | `keccak256(pk)` | `pk` itself |
| Verifier gas | 21,200 | 23,500 |

## 3. Chain by chain

| | Ethereum | Ethereum Classic / Mordor | Polygon, Base, Optimism, Arbitrum |
| :-- | :-- | :-- | :-- |
| Frames | Hegotá, undated | "Stinger" fork, undated; follows Ethereum mainnet activation | Not established. No commitment was looked for or found |
| Retired key rejected by `ecrecover` | If EIP-8151 ships | **No**, as designed so far: retirement is per account, and a global 8151 is excluded | n/a |
| Base fee | Burned | Zero. The whole fee goes to the miner | n/a |
| FairWins contracts there | Account factory, routers | Wager registry, pools and membership on Mordor; account stack and Protect guard on both | Polygon is the primary chain |
| PQ option without a fork | ERC-4337 account plus an in-EVM verifier | Same, but no bundler is configured | Same |

**ETC-specific points**

- **It gains the most.** The passkey account stack is deployed on 61 and 63 but has no bundler, so it cannot send.
  Frames carry account abstraction in the protocol and need no bundler.
- **Deploy before the fork, or change its constants.** fukuii's draft calculates that EIP-8037 at ETC's ~8M gas limit
  caps a deployment at about 5,108 bytes of code and a block at about 81 new storage slots. The real cap is lower,
  because EIP-8037 counts the transaction's execution gas against the same limit. `WagerRegistry` sits against the 24 KB
  code limit, so neither a new deployment nor an upgrade of it would fit. This is an upgrade-path risk for
  funds already in escrow, and it is worth raising while the ECIP is a draft.
- **Capacity is small.** EIP-8141 puts a simple leanSPHINCS transfer at about 290,000 gas, so an 8M block holds
  about 27.
- **The exclusion of EIP-8151 deserves a second look.** The rule is global, but it only affects accounts that have
  already given up ECDSA, so it is opt-in in effect.
- **The draft predates the current EIP-8141**, which now also requires 7851, 7997 and 8565. 8565 in turn requires 8151.
  The draft lists 7997 as not adopted.
- fukuii refuses type `0x06` on ETC in both new RPC methods until ETC has its own profile.

**Polygon is the constraint on product planning.** Membership settles there, and so do most wagers. Frame support on
Ethereum or ETC does not reach those members. The route that works on every chain is the smart account.

## 4. Signing-surface matrix

"Sends calls" means the surface only needs a transaction from the account. "Signs messages" means a contract or a
server checks a signature later. The second group is where the work is.

| Surface | Today | With a leanSPHINCS (keyed) account | Work |
| :-- | :-- | :-- | :-- |
| Self-submitted wagers, pools, membership, staking, bridge, earn | secp256k1 wallet | Works; `msg.sender` is unchanged | Build type-6 transactions |
| Relayed intents (`…WithSig`), `SignerIntentBase` | ECDSA, then ERC-1271 | **Fails**: no code answers ERC-1271 | Smart account, or frames instead of the relayer |
| Relayed USDC payments (EIP-3009) | `v, r, s` overload only | **Fails**, and already fails for passkey accounts | `approve` and call in one frame transaction |
| Open-challenge claim code | secp256k1 key from a ~2^44 code | Unaffected by member keys, but itself quantum-exposed | New claim scheme |
| Passkey accounts (ERC-4337) | P-256 or address owners | Owner encoding allows 32 or 64 bytes; a 40-byte key does not fit | §5.6 |
| Sponsored gas (verifying paymaster) | KMS secp256k1 | n/a | §5.4 |
| Protect: approve and execute | `approveHash`, `msg.sender` | **Works** | Submit path only |
| Hardware: Ledger, Trezor | Types 0, 1, 2; others refused | Needs vendor support | Wait; keep the refusal |
| Hardware: Sigil | Signs a 32-byte digest built in the browser | secp256k1 frames feasible with no device change; leanSPHINCS is not | §5.7 |
| Recovered keys, floppy keystore | secp256k1 | Same as any wallet key | Migration path for admin keys |
| Predict, Collect, Hyperliquid orders | EIP-712, third-party verifiers | **Fails** | Depends on the venue |
| Member API grants, x402, Verify | ECDSA, some ERC-1271 | **Fails** to sign; **still accepts the old key** | §5.3 |
| Relayer and bundler gas keys | KMS and executor secp256k1 | n/a | Operator rotation, after KMS support |
| Envelope and backup encryption | Derived from a wallet signature | Old data needs the old key forever | §5.1, first |
| Bitcoin, Solana | secp256k1, ed25519 | Out of scope: each chain has its own answer | Track |

## 5. Findings

### 5.1 "Post-quantum" encryption keys that depend on an ECDSA key

`deriveXWingKeyPair` (`frontend/src/utils/crypto/envelopeEncryption.js`) asks the wallet to sign a fixed public
message and uses `keccak256(signature)` as the X-Wing seed. `lib/backup/backupCrypto.js` derives the backup key the same
way. The design needs the wallet to sign deterministically; otherwise members could not decrypt twice.

An attacker with a quantum computer recovers the ECDSA private key from any past transaction, signs the same public
message, and obtains the seed. ML-KEM is never attacked. The ciphertexts are public: envelopes and backups are on IPFS,
and backup pointers are on Polygon.

- **Affected:** accounts whose encryption key comes from a wallet signature.
- **Not affected:** passkey accounts, whose keys come from a 32-byte WebAuthn PRF secret by HKDF.
- **Not fixable backwards:** anything already published stays exposed. That is why this comes first.

A fix needs a secret that is not a function of the wallet key: a random seed held by the member, or a PRF secret. It
must be recoverable without the wallet, which is the hard product question. ADR-003 should be amended either way.

This also creates a trap for migration: a member who retires an ECDSA key must keep it to read old envelopes.

### 5.2 A keyed account cannot sign messages

EIP-8141's simplest post-quantum account has no executable code. Calls to it return empty, so ERC-1271 has no answer,
and the EIP says so directly. EIP-8565's `VOUCH` covers a signature only within one transaction.

So "move your account to a post-quantum key" would silently remove most of FairWins from that member. Two ways out:

- **Smart account with a post-quantum owner.** Keeps ERC-1271, so existing `…WithSig` paths work. Runs on every chain.
- **Replace messages with frames.** A relayed intent exists because the member has no gas. A frame transaction can
  carry the call itself. This removes the signature check rather than upgrading it, but only on chains with frames.

Recommendation: the first as the default, the second as an optimisation where it exists.

### 5.3 Verifiers that accept a retired key

These try ECDSA recovery first and return valid on a match, without looking at the account:

- `contracts/upgradeable/SignerIntentBase.sol`, `_isValidSignerSignature`
- `services/relay-gateway/src/memberApi/auth.js`, `src/intent/verify.js`, `src/x402/verify.js`
- `frontend/src/lib/verify/verifyMessage.js`, offline by design

On Ethereum with EIP-8151, the contract is protected by the precompile. Nothing protects the off-chain verifiers, and
on ETC nothing protects the contract. No account can be in this state today, so this is a requirement for later, not a
live defect.

The rule to adopt: **if the signer's code starts with `0xef0101`, an ECDSA match is not sufficient.** Verify stays
offline and synchronous, so it cannot check; it should say that the signature proves control of the *key*, and leave the
account's status to the existing on-chain step.

### 5.4 Sponsorship and the public mempool

Public nodes admit a frame transaction only when the sender approves both execution and payment, and only with proofs
for a protocol verifier. That excludes a FairWins paymaster and it excludes P-256 passkey proofs, because P-256 is no
longer a protocol verifier.

The mechanism changes shape. Today a bundler is reimbursed by the EntryPoint, so anyone can bundle. With frames, a
sponsored transaction needs a block producer that chooses to accept it. On Ethereum that means a builder relationship.
On ETC the whole fee goes to the miner, so a pool running fukuii could admit FairWins-sponsored transactions as a
policy, with no separate payment. That needs a pool-side admission rule that does not exist yet.

Keep the spec-050 paymaster. Plan frames as a second rail.

### 5.5 Protect

fukuii's devnet-0 scripts moved two owners of an unmodified 2-of-3 Safe v1.4.1 to leanSPHINCS and revoked their ECDSA
keys. `approveHash` and `execTransaction` worked from frame transactions; the revoked owner's ECDSA signature was
refused, with EIP-8151 active. A second script used a leanSPHINCS owner contract through ERC-1271, at about 0.8M gas
per check.

`SafePolicyGuardV2` counts the Safe's own `approvedHashes`, so it needs no change in principle. It has not been run in
that setup. That is the cheapest useful devnet test available to us.

### 5.6 Passkey accounts

- `MultiOwnable` accepts owners of 32 bytes (an address) or 64 bytes (a P-256 key). Adding a 40-byte key type means a
  new account implementation, and each member must approve the upgrade.
- An address owner may itself be a contract that answers ERC-1271 with a leanSPHINCS check. That fits the current
  encoding and needs no account upgrade.
- The leanSPHINCS repository's EVM verifier costs about 81,000 gas to run, but its signature costs about 470,000 gas of
  calldata after Glamsterdam. On rollups the data cost dominates.
- The passkey PRF secret could seed a leanSPHINCS key with no new backup for the member. The cost is that the signing key
  would then sit in browser memory rather than in the secure enclave. That trade needs a security review.
- P-256 has the same quantum weakness as secp256k1. A passkey account is not post-quantum because it uses a passkey.

### 5.7 Signers

- **Sigil.** A frame transaction's hash *is* its signature hash. Any service that signs a caller-supplied 32-byte
  digest can therefore be made to authorise a transaction without knowing it. The browser builds the digest, so the
  risk is the same as today's; the daemon still cannot tell the member what it is signing.
- **leanSPHINCS keys have a lifetime signing limit**: 130,687 signatures for the standard profile, 33,981,680 for the
  automated one. Nothing enforces it, and it is a total across all devices and chains. A member is unlikely to reach
  it; a relayer key could. A shared key needs a counter that refuses at the limit.
- **Recovery phrases.** The project's derivation document requires 24 words. Our recovery flow accepts 12 to 24, so
  shorter phrases must be refused for this purpose.

### 5.8 Reading type-6 transactions

Tested with ethers 6.17.0 and viem 2.56.5 (within this repo's declared ranges) against #907's shapes:

| Call | ethers | viem |
| :-- | :-- | :-- |
| `getTransaction` | **Throws** (`gasLimit` is null) | Returns it; `type` and `value` undefined, `frames` kept |
| `getBlock`, hashes only | Works | Works |
| `getBlock` with full transactions | **Throws for the whole block** | Works |
| `getTransactionReceipt` | Works; drops `payer` and `frameReceipts` | Works; keeps both |
| Parse or broadcast raw `0x06` | **Throws** | Parsing throws |

Exposure is small. In a search of `frontend/src`, `services`, `scripts` and `packages`, the only calls that would throw
are in two operator scripts, `scripts/utils/trace-transaction.js` and `scripts/utils/check-current-state.js`.

The subtler issue is meaning. #907 reports `status: 0` if **any** frame failed, but frames outside an atomic batch keep
their effects. `waitForReceipt` treats `status: 0` as "nothing happened". Every multi-call frame transaction we build
must therefore be atomic, and receipts for type 6 must be read per frame.

## 6. Recommended sequence

| # | Work | Depends on | Owner |
| :-- | :-- | :-- | :-- |
| 1 | Encryption keys independent of the wallet key; amend ADR-003 | Nothing | `latch` |
| 2 | One signature-verdict rule for all verifiers, including the `0xef0101` check | Nothing; harmless before the fork | `latch`, `relay` |
| 3 | Type-6 reads: per-frame receipts, no throw, honest partial outcomes | #907 shape | `relay`, `glass` |
| 4 | Devnet test of Protect with leanSPHINCS owners and `SafePolicyGuardV2` | fukuii `hegota-devnet-1` | `custos` |
| 5 | Post-quantum owner for the smart account, as a contract owner first | leanSPHINCS audit | `latch` |
| 6 | Frame submission as a rail in `writeRail.js` / `submitOn.js`; ETC and Mordor first | Stinger profile | `relay`, `latch` |

Items 1 to 3 are safe to start now. Items 5 and 6 should stay behind a flag and off production builds.

The compiler is a dependency for 6: our contracts use solc 0.8.24 targeting `paris`, which has no way to emit the frame
opcodes. No current contract needs them.

## 7. Decisions needed

1. **Spec shape.** Recommended: two specs, one for item 1 and one for items 2 to 4. They have different urgency and
   different reviewers.
2. **ETC upgrade path.** Whether to raise the deployment-size limit and the missing EIP-8151 equivalent on the Stinger
   ECIP before it is final.
3. **Sponsorship on ETC.** Whether a pool-side admission rule in fukuii is wanted.

## 8. What was not verified

- Nothing was run against a live devnet or a fukuii node. The Safe results are fukuii's, read from its changelog.
- No production signing code was changed, and no FairWins test suite was run.
- Plans for frames on Polygon, Base, Optimism and Arbitrum were not researched.
- No standard wallet method for requesting a frame-transaction signature was found, but the search was not exhaustive.
- Whether Cloud KMS, Ledger, Trezor or the venues we integrate plan to support leanSPHINCS was not researched.
- The signature-size limits on our gateway and relayer were not tested against a 6,772-byte signature.

## Sources

- EIPs: [8141](https://eips.ethereum.org/EIPS/eip-8141), [8081](https://eips.ethereum.org/EIPS/eip-8081),
  [7851](https://eips.ethereum.org/EIPS/eip-7851), [8151](https://eips.ethereum.org/EIPS/eip-8151),
  [8565](https://eips.ethereum.org/EIPS/eip-8565)
- execution-apis [#907](https://github.com/ethereum/execution-apis/pull/907) and
  [#894](https://github.com/ethereum/execution-apis/pull/894)
- [ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs)
- fukuii: `docs/specifications/FRAME-TRANSACTIONS.md`, specs 032, 034 and 039, `changelog.d/B-981`, `changelog.d/B-992`
- This repo: [ADR-003](../adr/003-xwing-post-quantum-encryption.md),
  [cryptographic bill of materials](../architecture/workbook/05-cryptographic-bom.md)
