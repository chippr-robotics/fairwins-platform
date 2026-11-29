# Feature Specification: Identity verification hooks (KYB and KYC through the tenant's provider)

**Feature Branch**: `121-identity-verification-hooks`

**Created**: 2026-11-29

**Status**: Draft. Tracking issue #1767.

**Input**: Owner direction, 2026-11-28: KYC and KYB as pluggable hooks; the tenant brings its own
provider; the platform holds no personal data.

## Context

Institutional tenants must know their customers. The platform must not hold identity documents,
names or dates of birth. So identity checks run in the tenant's own provider (Persona, Sumsub,
Alloy or similar), and the platform receives only a signed verdict about an opaque subject
reference.

Access runs through gates in order: the edge invite (spec 117), KYB for the organisation, KYC for
each person, credential binding, address screening, then a check on every action. This spec covers
KYB, KYC and credential binding, and the caller tier the gateway uses (spec 106 defines anonymous,
human, address and member tiers).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A person is verified without the platform seeing their documents (Priority: P1)

An invited person starts verification. The app hands them to the provider's hosted flow, where
documents and selfies go straight to the provider. When the provider decides, the platform gets a
signed verdict and the person moves on.

**Why this priority**: It is the only way in for a regulated tenant.

**Independent Test**: In a provider sandbox, complete a verification; the platform's stored record
has status, level, expiry, provider and timestamps, and no personal field.

**Acceptance Scenarios**:

1. **Given** an invited person, **When** they start verification, **Then** the API asks the provider
   for a session for an opaque subject reference and the app opens the provider's hosted flow.
2. **Given** the provider's signed verdict, **When** the webhook receives it, **Then** the signature
   is checked and only status, level, expiry, provider name and timestamps are stored.
3. **Given** an unsigned or wrongly signed webhook, **Then** it is rejected and nothing changes.

---

### User Story 2 - The organisation is verified first (Priority: P1)

Before any person from an organisation is verified, the organisation passes KYB through the same
hook at organisation level. Its verdict carries the organisation's LEI where the provider
returns one.

**Why this priority**: Institutional access is by organisation.

**Independent Test**: In a sandbox, a person from an organisation without a KYB pass cannot start
KYC; after the pass, they can.

**Acceptance Scenarios**:

1. **Given** an organisation without a KYB pass, **When** one of its people starts KYC, **Then** the
   app says the organisation is not verified yet.
2. **Given** a KYB pass, **Then** its people can start KYC and their role comes from the verdict.

---

### User Story 3 - The credential is bound after verification (Priority: P1)

A passkey or hardware key is registered only after KYC passes, and it is tied to the provider's
subject reference, not to a name.

**Why this priority**: It links "this person was verified" to "this key signs".

**Independent Test**: Account creation before a pass is refused; after a pass, the new credential
carries the subject reference.

**Acceptance Scenarios**:

1. **Given** no KYC pass, **When** the person tries to create a passkey account, **Then** it is
   refused with a reason.
2. **Given** a pass, **When** they register a credential, **Then** it is bound to the subject
   reference.

---

### User Story 4 - Verified callers get a tier, and lose it at once (Priority: P2)

The gateway's caller tiers gain a verified rung above address. Every action checks the session is
at the verified tier and within policy limits. When the provider pushes a change (expiry, a
watchlist hit), access drops at once.

**Why this priority**: A verdict that can't be withdrawn is a one-time check, not a control.

**Independent Test**: Push an expiry from the sandbox; the next request from that session is
refused at the verified tier.

**Acceptance Scenarios**:

1. **Given** a verified session, **When** it calls a verified-tier route, **Then** it is served.
2. **Given** the provider pushes a watchlist hit, **Then** the next request from that subject is
   refused and the app says verification needs attention.

### Edge Cases

- Provider outage: new verifications wait; existing verified sessions keep their tier until expiry.
- A person verified by one tenant's provider is not verified for another tenant.
- Travel rule data (IVMS 101 originator and beneficiary) goes through the tenant's own travel-rule
  provider in the same way; the platform passes references only.
- The provider's hosted flow is one of the two named exceptions to spec 119's network policy.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Identity providers MUST sit behind one adapter interface (start session, verify
  webhook signature, map verdict, receive change pushes), with one adapter per provider.
- **FR-002**: One reference adapter MUST ship first, chosen for its sandbox.
- **FR-003**: The platform MUST store only subject reference, level requested, status, level,
  expiry, provider name and timestamps; never names, documents, images or dates of birth.
- **FR-004**: Webhooks MUST be signature-checked; unverifiable ones are rejected.
- **FR-005**: KYB MUST pass before KYC for people of that organisation.
- **FR-006**: Credential registration MUST require a KYC pass and bind to the subject reference.
- **FR-007**: The gateway MUST add a verified tier above address (spec 106) and check it on every
  verified-tier route.
- **FR-008**: Provider change pushes MUST take effect on the next request.

### Key Entities

- **Subject reference**: opaque id shared with the provider; the only link between a person and
  the platform.
- **Verdict**: subject reference, level, status, expiry, provider, timestamps. No personal fields.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A search of the platform's stores after a full sandbox run finds no personal field.
- **SC-002**: A provider expiry or watchlist push revokes access by the next request.
- **SC-003**: Adding a second provider needs a new adapter only, with no change outside it.

## Delivery

| | |
|---|---|
| Plan step | 9 |
| Depends on | Spec 117 (invites); spec 106's caller tiers |
| Waits on | The owner's yes to a provider sandbox account, then the provider's signup (days to a few weeks, a guess) |
| Agent build | 2 to 3 days |
| Calendar | 2 to 3 weeks from the owner's yes |

## Assumptions

- Where verdicts are kept and how they reach the gateway is part of the API's service side and out
  of scope here; this spec fixes what is kept and what is never kept.
- While the platform is hosted for a tenant, wallet addresses tied to verified people and request
  IPs are still personal data, and the platform acts as processor.
