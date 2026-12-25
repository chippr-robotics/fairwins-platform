# Quickstart: validate spec 126

## Slices 1 to 3 (no network needed)

```bash
npm test --workspace services/relay-gateway
cd frontend && npx vitest run src/test/verify src/test/chains src/test/reports src/test/bridge
```

Expected: every shared case passes in both suites, and recorded type-6 responses raise no exception.

By hand, in Protect ▸ Verify:

1. Check a wallet signature with the network tab open. No request is made, and the title is "Signed
   with this address's key".
2. Choose a network and press *Check on-chain*. The title becomes "Signature is valid".

A retired account cannot exist on a live network, so that case is covered by tests only.

## Slice 4 (devnet)

Needs a synced fukuii node on the devnet, a funded throwaway account, and a fukuii checkout at the
revision named in `research.md`. Keys come from a file outside this repository.

| # | Case | Expected |
| :-- | :-- | :-- |
| P1 | Deploy Safe v1.4.1 and `SafePolicyGuardV2` | runtime code equals the canonical Safe and our build |
| P2 | 2-of-3 Safe with ECDSA owners; set the guard and a rule that owner 1 must approve | rules read back as set |
| P3 | Baseline transfer within the rule | executes |
| P4 | Owners 1 and 2 move to leanSPHINCS; their ECDSA keys are retired | code starts with `0xef0101` |
| P5 | Owner 1 approves the hash in a frame transaction; owner 2 executes in another | executes |
| P6 | Owner 2 approves; owner 1 executes without a separate approval | executes: the executor counts |
| P7 | Owners 2 and 3 meet the threshold without owner 1 | the guard refuses |
| P8 | An amount over the rule's limit | the guard refuses |
| P9 | A signature from owner 1's retired ECDSA key | the Safe refuses (`GS026`) |
| P10 | Owner 1 is removed, then a transaction needs their approval | the guard refuses |
| P11 | `classifyAccountCode` on owner 1's code, as read from the node | `retired` |

Record in `research.md`: date, network, client version, EIP pins, transaction hashes and every
result, including failures. If the guard fails a case, stop: a fix is a new guard version and its
own spec.
