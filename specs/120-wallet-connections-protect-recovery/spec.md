# Feature Specification: Wallet connections under Protect and Recovery

**Feature Branch**: `120-wallet-connections-protect-recovery`

**Created**: 2026-11-29

**Status**: Draft. Tracking issue #1766.

**Input**: Owner decisions, 2026-11-29: browser extension wallets and WalletConnect move out of
sign-in and into Protect (custody) and Recovery, so a member can import or verify a wallet they
own and link custody providers over WalletConnect. Vault owners stay open: any address can be an
owner and any Safe can be loaded, with the elevated risk handled by address screening and
monitoring.

## Context

Today extension wallets and WalletConnect are sign-in methods beside passkeys, hardware wallets
(spec 085) and Sigil (spec 111). Vault approvals (`lib/custody/vaultTransaction.js`) are on chain:
each owner calls `approveHash`, and any owner calls `execTransaction`, so every owner's wallet
broadcasts its own transaction.

That conflicts with spec 119, where every broadcast goes through the FairWins API. A wallet that
broadcasts by itself skips the API and any check it makes. So connected wallets become signers, not
senders: they sign as an owner of a Safe vault or of the member's smart account, and the API
broadcasts.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Sign-in is passkey, hardware or Sigil only (Priority: P1)

The sign-in and account-creation screens offer passkey, hardware wallet and Sigil. Extension
wallets and WalletConnect no longer appear there.

**Why this priority**: It is the boundary the rest of the spec builds on.

**Independent Test**: Render sign-in with every feature on; no extension or WalletConnect option
appears, and no WalletConnect code loads.

**Acceptance Scenarios**:

1. **Given** the sign-in screen, **Then** it offers passkey, hardware and Sigil only.
2. **Given** a member who used to sign in with an extension wallet, **When** they open the app,
   **Then** they are told to create a passkey account and connect the old wallet under Protect.

---

### User Story 2 - Connect a wallet you own under Protect or Recovery (Priority: P1)

A member opens Protect or Recovery and connects a wallet: an extension wallet, or a custody
provider over WalletConnect. They prove control by signing a message, and can add the wallet as an
owner of a vault or of their smart account.

**Why this priority**: It keeps what extension wallets and custody providers were good for, without
them sending transactions.

**Independent Test**: On testnet, connect an extension wallet in Protect, verify it with a signed
message, add it as a vault owner; the vault's owner list shows it.

**Acceptance Scenarios**:

1. **Given** Protect, **When** a member connects a wallet and signs the verification message,
   **Then** the wallet shows as verified and can be named as an owner.
2. **Given** the WalletConnect flag is off for the tenant, **Then** only extension wallets are
   offered and WalletConnect's relay is never contacted.
3. **Given** Recovery, **When** a member connects a wallet, **Then** it can be named as a recovery
   signer for their account.

---

### User Story 3 - Vault approvals are off-chain signatures the API executes (Priority: P1)

Vault owners approve by signing the Safe transaction hash (EIP-712) off chain. The API collects the
signatures and, once the threshold is met, executes the transaction.

**Why this priority**: Without it a connected wallet would still have to broadcast.

**Independent Test**: On testnet, a 2-of-3 vault with a passkey owner and a connected-wallet owner
proposes a transfer; both sign off chain; the API executes; no owner wallet sends a transaction.

**Acceptance Scenarios**:

1. **Given** a proposal, **When** an owner approves, **Then** they sign the Safe transaction hash and
   no transaction is sent from their wallet.
2. **Given** signatures reaching the threshold, **Then** the API executes the transaction and the
   proposal shows its hash and status.
3. **Given** a signature from an address that is not a current owner, **Then** it is rejected
   before execution.

---

### User Story 4 - Open owners, with the risk shown (Priority: P2)

A vault can name any address as an owner, and any existing Safe can be loaded. Each owner address
is screened when it is added or loaded and monitored after that. A vault with owners from outside
the platform shows a higher risk score.

**Why this priority**: Openness is the owner's call; the risk has to be visible.

**Independent Test**: Load an existing testnet Safe with an outside owner; the owner shows as
outside the platform and the vault's risk score rises.

**Acceptance Scenarios**:

1. **Given** a new owner address, **When** it is added, **Then** it is screened first, and a hit
   blocks the change with a reason.
2. **Given** a loaded Safe, **Then** each owner is screened and the vault shows which owners are
   outside the platform.

### Edge Cases

- Any owner holding enough signatures can still call `execTransaction` directly, outside FairWins.
  Checks before broadcast cover transactions started in FairWins; others are seen after they land.
  For vaults created in FairWins, an optional screening co-signer closes that gap, as a platform
  key among the owners or as a Safe transaction guard that requires its signature.
- Existing vault proposals approved on chain under the old flow: they still execute; new proposals
  use off-chain signatures.
- A connected wallet that disconnects mid-signing: the proposal keeps the signatures it has.
- WalletConnect is the second named exception to spec 119's policy; it loads only on the Protect
  and Recovery connection screen.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Sign-in and account creation MUST offer passkey, hardware wallet and Sigil only.
- **FR-002**: Protect and Recovery MUST offer a wallet connection: extension wallet, or WalletConnect
  behind a tenant flag.
- **FR-003**: A connected wallet MUST prove control with a signed message before it can be named as
  an owner or recovery signer.
- **FR-004**: A connected wallet MUST NOT send transactions; it signs as an owner and the API
  broadcasts.
- **FR-005**: Vault approvals MUST use off-chain EIP-712 signatures over the Safe transaction hash,
  collected and executed by the API.
- **FR-006**: Any address MAY be named as an owner and any Safe MAY be loaded; each owner MUST be
  screened on add or load and monitored after.
- **FR-007**: Vaults with owners outside the platform MUST show a higher risk score.
- **FR-008**: Vaults created in FairWins MAY add a screening co-signer (platform owner key or Safe
  transaction guard), off by default.
- **FR-009**: WalletConnect code and its relay host MUST load only on the connection screen.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Zero transactions sent from connected wallets in the end-to-end suite; every vault
  execution comes from the API.
- **SC-002**: Every owner address added or loaded in the suite has a screening result before the
  change completes.
- **SC-003**: Sign-in offers three methods on every tenant build.

## Delivery

| | |
|---|---|
| Plan step | 8 |
| Depends on | Spec 119 step 6 (the API RPC endpoint) |
| Waits on | Testnet runs of the new Safe signing flow; the owner's review of the screens |
| Agent build | 2 to 3 days |
| Calendar | 1 to 1.5 weeks |

## Assumptions

- The API's signature collection, execution and screening are built and operated outside this
  repository.
- Vault contracts are unchanged; Safe's own off-chain signature format is used.
