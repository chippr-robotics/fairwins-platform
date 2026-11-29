# Feature Specification: Docs, blog and principles for the hosted platform

**Feature Branch**: `123-hosted-platform-docs`

**Created**: 2026-11-29

**Status**: Draft

**Input**: Owner decision, 2026-11-29: the repository stays public under Apache 2.0; the docs get
rewritten for the hosted platform.

## Context

The README, the docs site and the blog describe a client-only app with no backend (README:
"No backend: state..."), an optional gateway (spec 036) and open sign-up. After specs 117 to 122
that is no longer true: access is invite-only, the FairWins API is required, identity checks run
through the tenant's provider, and the admin console is separate.

This spec rewrites the public description to match what shipped. It goes last because it describes
what landed, not what is planned.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A reader learns what the platform is today (Priority: P1)

Someone reading the README, the docs site or the blog learns that FairWins is an invite-only
hosted platform for institutional tenants, that the app talks only to the FairWins API, and that
identity data stays with the tenant's provider.

**Why this priority**: Public pages that describe the old design mislead prospects and members.

**Independent Test**: A grep of README, `docs/` and the blog for "no backend", "optional gateway",
"sign up", member RPC overrides and the bring-your-own-key rail finds no current claim.

**Acceptance Scenarios**:

1. **Given** the README, **Then** it describes invite-only access, the required API and the
   separate console.
2. **Given** a page that described a retired feature, **Then** it is removed or marked retired with
   the date and the replacing spec.

---

### User Story 2 - Principles match the platform (Priority: P2)

The constitution and the spec 036 "optional gateway" rule are amended so the FairWins API is a
required component, with the amendment recorded under the constitution's governance section.

**Why this priority**: Plans are checked against the constitution; a stale one fails every check.

**Independent Test**: The amended constitution names the API as required; spec 036's rule points to
this spec.

**Acceptance Scenarios**:

1. **Given** the amended constitution, **When** a plan for a feature that uses the API is checked,
   **Then** the check passes without an exception.

### Edge Cases

- Public text names the FairWins API and its role, never how it is built inside.
- Pages other repositories or tests cite (for example runbooks) keep their paths, or the citations
  move in the same PR.
- `docs/runbooks/credential-rotation.md` lists unrelated workloads; that list is removed.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: README, docs site and blog MUST describe the hosted, invite-only platform.
- **FR-002**: Pages for retired paths (member RPC overrides, keyed RPC, public RPC defaults, the
  bring-your-own-key rail, extension wallets and WalletConnect as sign-in) MUST be removed or marked
  retired.
- **FR-003**: The constitution and spec 036 MUST be amended to make the API required.
- **FR-004**: Public text MUST describe the API by what it does for the app, not by its internal
  design.
- **FR-005**: Every public page changed MUST be reviewed by the owner before merge.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Zero current claims of "no backend" or open sign-up in README, `docs/` and the blog.
- **SC-002**: Every retired path in FR-002 has no page that presents it as current.

## Delivery

| | |
|---|---|
| Plan step | 11 |
| Depends on | Specs 117 to 122 landing |
| Waits on | The owner's review of every public page |
| Agent build | 1 to 2 days |
| Calendar | About 1 week |

## Assumptions

- The blog is `docs/blog` in this repository.
