# Feature Specification: Encryption keys that do not depend on the wallet key

**Feature Branch**: `125-wallet-independent-encryption-keys`

**Created**: 2026-12-25

**Status**: Reserved. Spec skeleton only; one product question is open (see Open questions).
`/speckit-clarify`, `/speckit-plan` and `/speckit-tasks` follow in the feature PR.

**Input**: "We need to begin the work of preparing FairWins for frame transactions and post-quantum
signatures." This is the first of two specs from that work. The second covers signature checking,
frame-transaction reads and Protect.

## Problem statement

FairWins encrypts private wager terms and member backups. ADR-003 chose X-Wing, a hybrid that
includes ML-KEM, so that data recorded today stays private when quantum computers arrive.

For a member who signs in with a wallet, that goal is not met. The encryption key is computed from
the wallet's ECDSA signature of a fixed, public message. Someone who recovers the ECDSA key from a
past transaction can sign the same message and compute the encryption key. They never have to attack
ML-KEM. The encrypted data is public, so it can be recorded now and read later.

Members who sign in with a passkey are not affected: their keys come from a secret held by the
passkey, not from a signature.

There is a second effect. A member who later retires their ECDSA key must still keep it, because it
is the only way to read their old data.

Evidence: `docs/research/frame-transactions-and-pq-signatures.md`, section 5.1.

## Scope

- Encryption keys for private wager terms, for members who use a wallet.
- The key that protects the encrypted member backup.
- Reading data that was encrypted under the old keys.
- Recovery of the new secret on another device.
- An amendment to ADR-003 that states what it protects, and from when.

## Out of scope

- Post-quantum transaction signatures, account migration and signature verification (the second spec).
- Changing the encryption algorithms. X-Wing and ChaCha20-Poly1305 stay.
- Passkey members' keys, unless the plan finds that they need the same recovery path.

## User Scenarios & Testing *(mandatory)*

### User Story 1: New private data uses an independent key (Priority: P1)

As a member who uses a wallet, I create or accept a private wager and only the parties can read its
terms, even if someone later obtains my wallet's signing key.

**Independent test**: with the wallet key and all public data, but without the new secret, the terms
of a new private wager cannot be decrypted.

### User Story 2: I can still read my old data (Priority: P1)

As a member with existing private wagers and backups, I can open all of them after the change.

**Independent test**: data encrypted under each earlier version opens after the member moves to the
new key.

### User Story 3: I can recover on another device (Priority: P1)

As a member who loses a device, I can get my encryption secret back in the way I was told about when
it was created.

**Independent test**: starting from an empty browser, a member follows the recovery path and opens
their backup and one private wager.

### User Story 4: I am told what is and is not protected (Priority: P2)

As a member, I can see whether my data uses the new key. I am told that data already published under
the old key cannot be made safe after the fact.

### Edge cases

- The other party to a wager has not moved to a new key, or has published only an old one.
- The member uses the same wallet on two devices and only one has the new secret.
- The member loses the secret and still has the wallet.
- The secret exists but cannot be read (locked, or the passkey provider refuses).
- The backup is locked with the secret that it would be needed to restore.

## Requirements *(mandatory)*

- **FR-001**: New encryption keys MUST NOT be computable from the wallet's signing key, or from any
  signature it makes, together with public data.
- **FR-002**: The member's secret MUST NOT leave the device unencrypted, and MUST NOT be logged.
- **FR-003**: Data encrypted under every earlier version MUST stay readable by a member who holds
  the old key.
- **FR-004**: The member MUST be told how to recover the secret, and what is lost without it, before
  any data depends on it.
- **FR-005**: A missing or unreadable secret MUST be reported as that. It MUST NOT be shown as
  "no data", and MUST NOT cause a new secret to silently replace it.
- **FR-006**: The app MUST NOT claim protection for data that was published under an old key.
- **FR-007**: When a counterparty has only an old key, the app MUST say so before the member shares
  private terms.
- **FR-008**: A member who retires a wallet key MUST be warned first if old data still depends on it.
- **FR-009**: ADR-003 MUST be amended to state the limit of the original design.

## Success Criteria *(mandatory)*

- **SC-001**: A test that holds the wallet key and all public data, but not the new secret, fails to
  decrypt new wager terms and new backups.
- **SC-002**: Every envelope and backup version in use today opens in the test suite after the change.
- **SC-003**: A member can restore on a clean device using only what they were told to keep.

## Open questions

- **[NEEDS CLARIFICATION: How does a member recover the secret without the wallet key?]** Today the
  wallet alone restores everything. An independent secret needs its own path, for example a passkey, a
  recovery phrase or file the member keeps, or a mix. Each one changes what a member can lose.

## Assumptions

- No network upgrade is needed. This can ship before frame transactions exist on any network.
- Changes to the on-chain key registry, if any, are decided in the plan.
