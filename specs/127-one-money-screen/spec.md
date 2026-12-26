# Feature Specification: One money screen

**Feature Branch**: `127-one-money-screen`

**Created**: 2026-12-26

**Status**: Reserved. Plan and tasks follow in the feature pull request.

**Input**: "I like the one money screen." The choice between three layouts in the interface audit
(backlog B-060, pull request #1804). Backlog item: B-067.

## Problem statement

A member who wants to move money has to guess which of three places to open:

- **Payments** (`/app`) can pay, request and wager.
- **Transfer** (`/wallet?tab=paytransfer`) can also send. It uses a second form with its own asset
  list, screening, group-payment and confirm code, on the same `useTransfer` engine.
- **Transfer ▸ Wagers** offers six ways to start a wager. Payments ▸ Wager offers one of the same six.

The two send forms have drifted. Only Transfer can choose the account to send from, fill in the
maximum, hide a balance, and say that a vault payment is a proposal. Only Payments can read a payment
request, carry a note, and offer to connect a wallet. A member who opens the wrong one does not find
the control they need.

## Scope

- Payments becomes the only place to send, request and wager.
- Bridge moves to Trade.
- Transfer leaves the menu. Every old link still works.

Out of scope: contracts, the send engine, fees, the gateway, wager rules, and any change to what a
member signs.

## User Scenarios & Testing

### User Story 1 - Send from one form (Priority: P1)

A member opens Payments and can do everything either form could do.

**Independent Test**: with a personal wallet, a vault and a recovered account, send from each on
Payments ▸ Pay without opening another section.

1. **Given** more than one account, **When** the member opens Pay, **Then** a From control lists them,
   and choosing one changes the balances and the assets offered.
2. **Given** a vault is selected, **When** the member reviews, **Then** the screen says that sending
   creates a proposal its signers must approve, and the button says Propose.
3. **Given** a selected asset with a known balance, **When** the member taps Max, **Then** the amount
   is that balance. A balance that has not been read offers no Max.
4. **Given** one account, **When** the member opens Pay, **Then** no From control is shown.

### User Story 2 - Wager from one place (Priority: P1)

A member opens Payments ▸ Wager and finds every wager type, the join and accept actions, and My Wagers.

**Independent Test**: start each wager type and open My Wagers from Payments ▸ Wager.

1. **Given** Wager is open, **Then** the open-challenge form is shown first, and the other types are
   listed under it.
2. **Given** wagers that need the member, **Then** My Wagers shows how many.
3. **Given** an activity notice or a shared four-word link, **When** it is opened, **Then** it lands on
   that wager or challenge as it does today.

### User Story 3 - Bridge beside swap (Priority: P2)

A member who wants an asset on another network finds Bridge in Trade, beside Swap and Wrap.

1. **Given** Trade is open, **Then** Bridge is one of its tabs and behaves as it does today.
2. **Given** a bridge is in progress, **Then** its status is listed there, including when new bridges
   are paused or the gateway cannot be reached.
3. **Given** a tenant without swap, **Then** Trade still offers Bridge. Bridge is a core surface today
   and must not disappear with the swap feature.

### User Story 4 - Old links keep working (Priority: P1)

1. `/wallet?tab=paytransfer` and `&view=transfer` open Payments ▸ Pay.
2. `&view=bridge` opens Trade ▸ Bridge. `&view=wrap` opens Trade ▸ Wrap.
3. `&view=wagers` and `/wagers` open Payments ▸ Wager.
4. A redirect keeps the rest of the query and the router state, so a shared code or a wager id
   survives it.
5. **Given** an asset's Transfer action, **When** it is opened, **Then** Pay starts on that asset.
   Today the link names the asset and the form ignores it.

### Edge Cases

- The selected asset is on another network: the existing switch step, naming the network.
- Bitcoin: its own fee and send panel, and never offered while acting as another account.
- An outcome that is unknown or partial (spec 126): the form still refuses a one-tap repeat.
- A tenant without wagers: no Wager mode, and wager links open Pay.
- Switching mode or section keeps a typed draft exactly as it does today.

## Requirements

- **FR-001**: Payments MUST offer every capability either send form has today. The plan carries a
  parity table, and no row may be dropped without the reason stated.
- **FR-002**: There MUST be one send form in the code. The other is deleted, not hidden.
- **FR-003**: What a member signs, the screening before it, the gasless and self-paid paths, and the
  spec-126 holds MUST be unchanged.
- **FR-004**: The fee line MUST be visible before confirmation, in the wording used elsewhere.
- **FR-005**: The mode MUST be in the URL (`/app?mode=pay|request|wager`), so it can be linked and
  Back works.
- **FR-006**: Every wager type, join, accept and My Wagers MUST be reachable from Payments ▸ Wager.
- **FR-007**: Bridge MUST be a Trade view with its in-flight list, and MUST remain for a tenant that
  has not enabled swap.
- **FR-008**: The links in User Story 4 MUST redirect without losing query values or router state.
- **FR-009**: Search and the assistant's `find_in_app` MUST return the new locations for "send",
  "transfer", "bridge" and "wager".
- **FR-010**: Constants and comments that name the old locations MUST be updated in the same change.

## Success Criteria

- **SC-001**: One send form, one wager entry point and one bridge entry point exist.
- **SC-002**: A member can send, request or start any wager in at most one more tap than today.
- **SC-003**: Every flow the coverage matrix lists for the moved surfaces is still covered, at the
  same depth.
- **SC-004**: The screens pass the capture review at 1440, 1280, 1024, 768 and 390 px.
