# Feature Specification: Admin console as its own deployable

**Feature Branch**: `118-admin-console-split`

**Created**: 2026-11-29

**Status**: Draft. Tracking issue #1764.

**Input**: Owner direction, 2026-11-29: split the admin control plane from the user panel so the
admin console never ships to users.

## Context

The admin area ships inside the user app today. It lives in `frontend/src/components/admin`
(58 files, about 15,000 lines) and `frontend/src/lib/admin`, and `App.jsx` mounts it at `/admin` and
`/admin/:appId`: the Control Room plus nine admin apps (access control, compliance, identity,
incident response, infrastructure, liquidity, maintenance, membership revenue, protocol config).
It is lazy-loaded and gated on on-chain operator roles (spec 071), so no member can use it. But
every member's browser can download it and read the whole operations surface.

This spec moves the console into its own app, image and origin, and its gateway routes onto their
own host. The console's code stays in this repository: it holds no data and only calls the admin
API.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The user app carries no admin code (Priority: P1)

A member's browser downloads nothing from the admin area, and the user app has no `/admin` route
and no link to one.

**Why this priority**: This is the point of the change.

**Independent Test**: Build the user app; a CI check finds no admin module, no admin route and no
admin chunk in the output.

**Acceptance Scenarios**:

1. **Given** a user app build, **When** the build gate scans it, **Then** it finds no module from
   the admin area and no `/admin` route, and passes.
2. **Given** a change that imports an admin module into the user app, **When** CI runs, **Then** the
   build gate fails and names the import.
3. **Given** a member opens `/admin` on the user origin, **Then** they get the app's not-found page.

---

### User Story 2 - An operator runs the console on its own origin (Priority: P1)

An operator opens the console origin, passes operator sign-in at the edge, and has every
Control Room and admin app function they have today, gated by the same on-chain roles.

**Why this priority**: Operations can't stop while the split lands.

**Independent Test**: Against a staging deployment, each of the nine admin apps and the Control
Room loads on the console origin and completes one read and one role-gated write on testnet.

**Acceptance Scenarios**:

1. **Given** an operator with an on-chain role, **When** they open the console origin after edge
   sign-in, **Then** the admin apps they hold roles for are available.
2. **Given** a person without edge sign-in, **When** they request the console origin, **Then**
   nothing from it is served.
3. **Given** a signed-in person without an on-chain role, **Then** the console shows no admin app,
   exactly as today.

---

### User Story 3 - Admin API routes are unreachable from the user app (Priority: P2)

Admin-only gateway routes (fee rows, finops, paymaster operations, compliance views) answer only
on the admin API host. The user app's API host does not serve them.

**Why this priority**: Moving the screens without the routes would leave the admin surface one
request away.

**Independent Test**: Each admin-only route returns not-found on the user API host and answers on
the admin API host for an authorised caller.

**Acceptance Scenarios**:

1. **Given** the user API host, **When** an admin-only route is called, **Then** it returns
   not-found.
2. **Given** the admin API host and an operator session, **When** the same route is called,
   **Then** it answers as today.

### Edge Cases

- Code both apps need today (chain config, contract clients, UI kit) is imported across the
  boundary. The mini-app catalog panel, the nav drawer, mini-app favourites and
  `lib/chains/estate.js` import from the admin area; those imports move to shared packages.
- Tenant theming applies to the console as well; the console reads the same tenant manifest.
- Native shells carry the user app only; they never include the console.
- An operator who is also a member uses the user origin as a member and the console origin as an
  operator, with separate sessions.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The console MUST be its own Vite app in the workspace (for example `apps/console`),
  with its own build and container image.
- **FR-002**: Code the user app and the console both need MUST live in shared workspace packages;
  neither app imports the other.
- **FR-003**: The user app MUST have no `/admin` route, no admin nav entry and no admin module.
- **FR-004**: A CI gate MUST fail any user app build that contains an admin module, an admin
  chunk or the `/admin` route.
- **FR-005**: The console MUST be served from its own origin, behind operator sign-in at the edge,
  with stricter edge rules than the user app.
- **FR-006**: Admin-only gateway routes MUST move to an admin API host; the user API host MUST NOT
  serve them.
- **FR-007**: On-chain role gating (spec 071) MUST stay as it is: edge sign-in decides who can load
  the console, on-chain roles decide what they can do in it.
- **FR-008**: Every admin function available before the split MUST be available on the console
  after it.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Zero admin modules in the user app's production build, checked in CI on every PR.
- **SC-002**: The user app's main bundle and total shipped size go down by the admin area's size.
- **SC-003**: Every admin route test that passes before the split passes against the console after
  it.

## Delivery

| | |
|---|---|
| Plan step | 5 |
| Depends on | Nothing earlier; it can start now |
| Waits on | Review of one large PR (about 58 files move); operator sign-in set up for the console origin |
| Agent build | 2 to 3 days |
| Calendar | 1 to 1.5 weeks |

## Assumptions

- The console origin, its operator sign-in and the admin API host are provisioned by the
  operator's deployment, outside this repository.
- The admin API host's own routes beyond those that exist in the gateway today are out of scope.
