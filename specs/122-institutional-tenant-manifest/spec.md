# Feature Specification: Institutional tenant manifest

**Feature Branch**: `122-institutional-tenant-manifest`

**Created**: 2026-11-29

**Status**: Draft. Tracking issue #1768.

**Input**: Owner decision, 2026-11-29: everything stays live (wagers, pools, Predict, perps,
collectibles and the rest of the DeFi surfaces), and each feature stays switchable per tenant, so
a tenant's compliance team sets its own scope.

## Context

Tenant manifests (spec 072) already switch features at build time: `tenants/features.json` lists the
feature ids, and a manifest may enable only listed ones. This spec adds an institutional tenant
template with every feature on, adds the switches the earlier specs in this series introduce, and
makes the manifest the one place a tenant's scope is read from.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The demo tenant shows everything (Priority: P1)

The hosted demo runs a manifest with every feature on, so a prospective tenant sees the whole
platform.

**Why this priority**: Working code makes the case.

**Independent Test**: Build with the institutional template; every surface in `features.json`
appears in navigation and routes.

**Acceptance Scenarios**:

1. **Given** the institutional template, **When** it is validated, **Then** it enables every listed
   feature and passes `npm run tenants:validate`.
2. **Given** a build from it, **Then** every feature's surface is reachable.

---

### User Story 2 - A tenant switches a feature off (Priority: P1)

A tenant's manifest leaves out a feature (for example wagers and Predict, which carry CFTC and
state questions). The surface is gone from navigation and routes, and its network hosts leave the
build's policy.

**Why this priority**: Scope is the tenant's call, not the platform's.

**Independent Test**: Build without `wagers` and `predict`; their routes 404, their nav entries are
gone, and no code from them is in the bundle.

**Acceptance Scenarios**:

1. **Given** a manifest without `predict`, **When** a member opens a Predict URL, **Then** they get
   not-found.
2. **Given** a manifest without `walletconnect`, **Then** the WalletConnect relay is absent from the
   build's content security policy (spec 120).

### Edge Cases

- Turning a value-holding feature off must not trap value: rule 5 of `tenants/README.md` still
  holds, and the exit path for that feature stays documented.
- A feature that depends on another (`assistant` for anything assistant-scoped) is refused by the
  validator if enabled alone.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: An institutional tenant template MUST enable every feature in `features.json`.
- **FR-002**: `features.json` MUST gain `walletconnect` (spec 120's connection screen) and
  `identity-verification` (spec 121), and lose `assistant-byok` (spec 119).
- **FR-003**: A disabled feature MUST be absent from navigation, routes and the built bundle.
- **FR-004**: A disabled feature's outside hosts MUST be absent from that build's content security
  policy.
- **FR-005**: The manifest MAY carry the tenant's identity provider choice and its public
  hosted-flow origin; it MUST NOT carry keys or secrets (rule 1).
- **FR-006**: The validator MUST check the new feature ids and their dependencies.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For each feature, a build with it off has none of its routes, nav entries or bundle
  chunks (checked in CI per feature).
- **SC-002**: The institutional template passes validation on every PR.

## Delivery

| | |
|---|---|
| Plan step | 10 |
| Depends on | Specs 118 to 121 landing, since they add or remove switches |
| Waits on | Those specs |
| Agent build | About 0.5 day |
| Calendar | 1 to 2 days after they land |

## Assumptions

- Feature switching stays build-time, as spec 072 defines it.
