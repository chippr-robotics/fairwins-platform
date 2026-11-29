# Feature Specification: Every network call through the FairWins API

**Feature Branch**: `119-api-only-network-access`

**Created**: 2026-11-29

**Status**: Draft. Tracking issue #1765.

**Input**: Owner direction, 2026-11-28: all RPC and third-party calls move behind the FairWins API;
no direct calls from the app.

## Context

The browser talks to more than 40 outside hosts today, and the content security policy in
`frontend/nginx.conf` also grants a blanket `https:` in `connect-src`. Chain RPC goes to public
endpoints or to a member's own override (spec 069); the bundler, the subgraph, prices, earn and
staking APIs, Polymarket, IPFS gateways, fonts and images each have their own host.

For an institutional tenant that is the wrong shape. The tenant cannot see or control what the
browser reaches, provider keys either sit in the bundle or aren't used, and nothing can check a
transaction before it reaches a chain.

After this change the browser talks to two origins, the app and the FairWins API, plus two named
exceptions: the identity provider's hosted flow (spec 121) and, on one screen, WalletConnect
(spec 120). The API's service side is out of scope here; this spec covers what the app calls and
what it stops calling.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Chain reads and writes go through the API (Priority: P1)

Every JSON-RPC call the app makes, on every chain, goes to the FairWins API's RPC endpoint. The
API allows only the methods the app uses.

**Why this priority**: RPC is most of the outside traffic and all of the write path.

**Independent Test**: With the network panel recorded through a full session (portfolio, send,
swap, vault proposal, wager), every RPC request goes to the API origin.

**Acceptance Scenarios**:

1. **Given** any supported chain, **When** the app reads a balance or sends a signed transaction,
   **Then** the request goes to the API's RPC endpoint for that chain.
2. **Given** a method not on the allowlist, **When** it is called, **Then** the API refuses it and
   the app shows an honest error.
3. **Given** a member who had set a custom RPC endpoint (spec 069), **When** they open the app after
   this change, **Then** the override is gone and the network panel no longer offers one.

---

### User Story 2 - Other services go through the API too (Priority: P1)

Prices, indexed history, earn and staking data, Polymarket reads, IPFS content, Bitcoin and
Solana reads come from the API. Polymarket orders are signed on the device and relayed by the API.

**Why this priority**: Any one direct host left in place keeps the blanket policy alive.

**Independent Test**: The same recorded session shows no request to any host other than the app,
the API and the two named exceptions.

**Acceptance Scenarios**:

1. **Given** the portfolio view, **When** prices load, **Then** they come from the API.
2. **Given** Predict, **When** a member places an order, **Then** it is signed on the device and sent
   to the API, which relays it; Predict stays live.
3. **Given** a page with fonts, NFT images or map tiles, **Then** they come from the app origin or
   the API's media path.

---

### User Story 3 - The policy is locked and CI holds it (Priority: P1)

`connect-src` lists the app origin, the API origin and the two named exceptions, and nothing else.
A CI check fails any change that adds a host.

**Why this priority**: Without the lock, hosts creep back.

**Independent Test**: Add a fetch to a new host in a test branch; the CSP test and the new-host gate
both fail.

**Acceptance Scenarios**:

1. **Given** the production `nginx.conf`, **Then** `connect-src` contains no wildcard scheme and no
   host outside the allowed set.
2. **Given** a PR that adds a host, **When** CI runs, **Then** it fails and names the host.
3. **Given** the native shells' CSP, **Then** it matches the web policy (the existing parity test).

### Edge Cases

- The API is unreachable: the app says so and offers no direct fallback. Signing still works
  offline; nothing broadcasts.
- A tenant that turns WalletConnect off: its host leaves `connect-src` for that tenant's build.
- Hardware wallets: the Trezor Connect frame stays only if hardware signing ships for the tenant;
  otherwise it is dropped from the policy.
- Mini-apps: they call through the host app's API client; a mini-app that fetches a host directly
  fails review and the CSP blocks it.
- Cloudflare Turnstile and Insights: dropped. Edge access control (spec 117) replaces Turnstile.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: All JSON-RPC traffic MUST go to the FairWins API's RPC endpoint, per chain.
- **FR-002**: Member RPC overrides (spec 069), the remaining keyed RPC paths (spec 107) and public
  RPC defaults MUST be removed from the app.
- **FR-003**: The bundler, indexed history (replacing direct subgraph queries), prices, earn and
  staking data, Bitcoin and Solana reads, Polymarket reads and order relay, and IPFS content MUST
  be reached through the API.
- **FR-004**: Fonts and images MUST be self-hosted on the app origin or served through the API.
- **FR-005**: The assistant bring-your-own-key rail (spec 104, GutterToken) MUST be retired, and
  the `assistant-byok` feature removed from `tenants/features.json`.
- **FR-006**: Turnstile and Cloudflare Insights MUST be removed.
- **FR-007**: `connect-src` MUST list only the app origin, the API origin, the identity provider's
  hosted-flow origin and WalletConnect's relay; `img-src`, `font-src` and `frame-src` MUST be cut
  to match.
- **FR-008**: A CI gate MUST fail any build that adds an outside host to the policy or to source.
- **FR-009**: Signing MUST stay on the device; the API receives signed transactions and owner
  signatures only.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A full recorded session reaches at most four origins: app, API and the two named
  exceptions.
- **SC-002**: Zero outside hosts in production `connect-src`, down from more than 40 plus `https:`.
- **SC-003**: Every value-moving flow covered by the end-to-end matrix passes with the API as the
  only network path.

## Delivery

| | |
|---|---|
| Plan steps | 6 (RPC through the API, overrides removed) and 7 (other third parties, self-hosted assets, locked policy and CI gate) |
| Depends on | Step 6 before step 7: the RPC endpoint is the first API surface the app depends on |
| Waits on | Review; a deploy of the API surface; provider keys held server-side |
| Agent build | 1.5 to 2 days (step 6), 2 to 3 days (step 7) |
| Calendar | About 1 week (step 6), then 1 to 1.5 weeks (step 7) |

## Assumptions

- The API's service side (method allowlist, provider keys, caching, the relay) is built and
  deployed by the operator and is out of scope here.
- Every broadcast passing through the API is what lets the platform check transactions before they
  reach a chain; that checking is out of scope here.
