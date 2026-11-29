# Feature Specification: Invite-only access and closing the open app

**Feature Branch**: `117-invite-only-access`

**Created**: 2026-11-29

**Status**: Draft. Tracking issue #1763.

**Input**: Owner direction, 2026-11-29: FairWins runs as an invite-only hosted platform for
institutional tenants. There is no public sign-up. Before the open app closes, existing members
get notice and a withdrawal window.

## Context

fairwins.app is open today: anyone can load the app, create a passkey account and use every
surface. The platform is moving to invite-only access for institutional tenants (specs 118 to 123
cover the rest of that move). This spec covers the front door: who can load the app, what a
visitor without an invite sees, and how members of the open app are told and can leave.

The app moves to its own host, `app.fairwins.app`, and the public landing page takes the apex
`fairwins.app`. Access control happens before the app loads, at the edge in front of the app
origin. The hosted
demo uses an edge access service; a tenant that runs its own deployment uses its own single
sign-on. The app itself enforces nothing about invites, so it carries no list of who is invited.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An invited person reaches the app (Priority: P1)

A person who received an invite opens app.fairwins.app, passes the edge sign-in, and lands in the app
as today.

**Why this priority**: Without it, nobody can use the platform once the gate is on.

**Independent Test**: With the edge gate on, an invited test identity reaches the app shell; the
same request without a session gets the edge's sign-in page and none of the app's assets.

**Acceptance Scenarios**:

1. **Given** an invite tied to an organisation, **When** the invitee signs in at the edge, **Then**
   the app loads and onboarding proceeds as today.
2. **Given** an invite that has already been used, **When** someone else tries it, **Then** the
   edge refuses it.
3. **Given** no edge session, **When** any app path or asset is requested, **Then** nothing from the
   app origin is served.

---

### User Story 2 - A visitor without an invite asks for access (Priority: P1)

A visitor who reaches fairwins.app without an invite sees a public landing page that explains the
platform and offers a "Request access" form. There is no sign-up route.

**Why this priority**: The public address keeps working as the platform's front page.

**Independent Test**: The landing page loads without an edge session, its form submits, and no
route on it creates an account.

**Acceptance Scenarios**:

1. **Given** a visitor with no invite, **When** they open fairwins.app, **Then** they see the
   landing page, not the app.
2. **Given** the landing page, **When** the visitor submits "Request access", **Then** they get a
   confirmation and the request reaches the operator; nothing else is stored about them.

---

### User Story 3 - A member of the open app is told and can leave (Priority: P1)

A member who used the open app before the change is told in the app, ahead of time, that it is
closing, by when, and how to take their funds out. During the notice window the app still works
for exits.

**Why this priority**: Members may hold stakes in open wagers, pools and challenges, or balances in
passkey accounts. Closing without notice would strand them.

**Independent Test**: During the notice window, a member with an open stake sees the notice and
completes a withdrawal; after the window, the landing page links to the self-submit exit guide.

**Acceptance Scenarios**:

1. **Given** the notice window is open, **When** a member opens the app, **Then** a notice shows the
   closing date and links to withdraw and to the exit guide.
2. **Given** the window has closed, **When** a former member opens fairwins.app, **Then** the
   landing page links to the self-submit exit guide, which works without the app.

### Edge Cases

- A member mid-transaction when the gate turns on: the gate turns on only after the notice window,
  and the notice says so.
- A stake that cannot settle before the window closes (an unresolved wager or challenge): the exit
  guide covers the self-submit path, which needs no FairWins service.
- A passkey made on the apex before the move: FR-009 keeps it usable on the app host.
- Native shells: they load the same origin, so they hit the same gate; a native build with no
  edge session shows the landing page's text and the request link.
- Invites for staff of a tenant on its own deployment: out of scope; the tenant's own SSO decides.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The app origin MUST serve nothing (HTML, scripts, styles, source maps, manifests)
  to a request without a valid edge session.
- **FR-002**: The app MUST have no public sign-up route. Account creation happens only after the
  edge has admitted the person.
- **FR-003**: Invites MUST be single-use and tied to an organisation. Invite issuing and checking
  live in the edge service and its operator tooling, not in the app bundle.
- **FR-004**: A public landing page MUST be served without an edge session, with a "Request
  access" form that collects an organisation name, a contact email and a free-text note, and
  nothing else.
- **FR-005**: During the notice window the app MUST show every member a notice with the closing
  date, a withdraw action and a link to the exit guide.
- **FR-006**: An exit guide MUST describe the self-submit paths for every value-holding surface
  members used on the open app (wagers, pools, challenges, passkey accounts), and MUST work
  without any FairWins service.
- **FR-007**: The notice window's length MUST be set by the owner before the notice ships. The owner
  set it on 2026-11-29: **7 days**, counted from the day the notice ships to production. It is short
  because the 2026-11-29 value census found no member funds on any chain, and the exit guide
  covers anything a member still holds, with no FairWins service needed.
- **FR-008**: The app MUST be served from `app.fairwins.app` and the landing page from the apex
  `fairwins.app`; an old app path on the apex MUST redirect to the same path on the app host.
- **FR-009**: The passkey relying-party ID MUST be pinned to the registrable domain (`fairwins.app`
  on the hosted demo, the tenant's domain elsewhere) rather than taken from the page's hostname
  (`frontend/src/lib/passkey/credentials.js` defaults to `location.hostname` today), so passkeys made
  on the apex keep working on the app host.

### Key Entities

- **Invite**: single-use, tied to one organisation, held by the edge service.
- **Access request**: organisation name, contact email, note. Sent to the operator; not stored by
  the app.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A request without an edge session to any app path returns no app content (checked
  across every route in the router and every built asset).
- **SC-002**: No route in the built app creates an account without an edge session.
- **SC-003**: Every member who held value at the start of the notice window was shown the notice
  at least once before the gate turned on, or holds nothing at the gate date.

## Delivery

| | |
|---|---|
| Plan step | 4 (with the member notice from step 3) |
| Depends on | The value census of the open app, which says who holds what and therefore what the notice and exit guide must cover |
| Waits on | The edge access setup; review (notice window set: 7 days, FR-007) |
| Agent build | About 0.5 day (landing page, notice, exit guide) |
| Calendar | 1 to 2 days after the notice window ends |

## Assumptions

- The hosted demo's edge gate and invites are configured outside this repository.
- Contracts stay on chain and keep working; closing the open app removes the interface, not the
  protocol.
