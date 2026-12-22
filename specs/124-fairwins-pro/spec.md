# Feature Specification: FairWins Pro, the self-custody edition on your own node

**Feature Branch**: `124-fairwins-pro`

**Created**: 2026-12-22

**Status**: Draft. Tracking issue #1778.

**Input**: Owner brief "FairWins Pro: self-custody edition on your own fukuii node" (2026-12-18), and
owner decisions of 2026-12-22: the two projects stay independent, with a signed build for a fukuii
release; the first release uses public sources only, with no Chippr-specific service; mini-apps are
in Pro; the app is free and open.

## Context

FairWins Pro is for a person who runs their own fukuii node at home or on their own server. The
app reads through that node, keys stay in the user's own wallet, and nothing about the user is
held on a Chippr server. When the node is down, syncing or behind head, the app falls back to a
public RPC and says so.

Pro is a tenant (spec 072), built from the same code as every other edition. It is the opposite of
the institutional direction in specs 117 to 123, where every call goes through the FairWins API.
Both directions have to live in one codebase, so the difference must be a manifest setting and
never a fork.

The node side is fukuii spec 039: an optional web mount, a token-checked gateway with a fixed
method list, and an opt-in address index. fukuii carries no FairWins code. It serves a signed
bundle as opaque files and answers a documented gateway protocol.

### What the code survey changed

The brief was written before the code was surveyed (`origin/staging` at `ff9189f9`). These
findings change the design, and the requirements below follow them.

1. **Specs 117 to 123 are drafts with no code, and 119 has no tenant switch.** 119 FR-002 removes
   member RPC overrides and public RPC defaults from the app for every tenant. 120 FR-004 says a
   connected wallet must not send a transaction. Pro needs both of the things they remove, so the
   choice has to become a manifest setting before either lands.
2. **The manifest's `settings.gateway`, `settings.subgraph` and `settings.chains` are not read by
   the app.** Gateway URLs come from `VITE_*` variables, and the subgraph URL has a hard-coded
   default behind its variable. A manifest that says "no gateway" changes nothing today.
3. **A browser cannot pin a certificate, and a web app behind a certificate warning cannot be
   installed.** Service workers do not register on an origin whose certificate the device does not
   trust. Pinning is possible only in the native shells, and only through native code, because
   WebView `fetch` cannot pin either.
4. **An extension wallet broadcasts through its own RPC.** MetaMask and WalletConnect wallets do
   not hand back a signed transaction. Only signers the app drives itself (Ledger, Trezor, Sigil)
   can have their transactions sent through the node.
5. **Hardware wallets are not a sign-in method today.** They exist only inside Protect, with a
   connected account already present.
6. **Passkey sign-in works without a bundler, but a passkey account cannot send without one.**
7. **One build serves one cohort.** `cohortChainIds()` follows `VITE_NETWORK_ID` at build time. A
   node on ETC needs a mainnet build and a node on Mordor or Sepolia needs a testnet build.
8. **Multicall3 batching is off for ETC (61) and Mordor (63)**, and JSON-RPC batching is off for
   them as well.
9. **Account history is local today.** The activity ledger (spec 092) shows what this app did on
   this device, plus wagers, pools and membership from a subgraph. Incoming transfers and
   transactions made elsewhere never appear. A node index is a new ledger source.
10. **There is no member-facing host-bundled mini-app.** Spec 093 does it for admin apps only, and
    spec 099 (network status) is specified as a registry package and is not built.
11. **The mini-app catalog lives on Polygon (137) or Mordor (63).** A node on ETC cannot serve it.
    The first-party `api-access` package calls the FairWins API and cannot work in Pro.
12. **IPFS uploads go through a same-origin proxy that holds Chippr's pinning key.** Encrypted
    backup upload and wager metadata depend on it.
13. **Swap, earn, staking, bridge and supply charge through the on-chain `FeeRouter`.** A shared
    tenant inherits those fees whatever its manifest says.
14. **Nothing publishes a web bundle or signs a release artifact today**, in this repository.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Pair with my node and see my accounts (Priority: P1)

An operator turns Pro on in their node and opens the app the node serves, or the native app. They
scan the pairing code, or type the node's address and the short code. The app shows the node's
network, head block and sync state, then asks which addresses to watch and how they sign.

**Why this priority**: Without pairing there is no Pro. Everything else reads through it.

**Independent Test**: Against a local node with the gateway on, pair a fresh browser profile and
confirm the portfolio shows balances labelled *Your node*, with no request to any other host.

**Acceptance Scenarios**:

1. **Given** a node with Pro on and a valid pairing code, **When** the user completes pairing,
   **Then** the app holds a session token and the node identity on this device only, and shows the
   node's network and head.
2. **Given** a pairing code that has expired or was already used, **When** the user submits it,
   **Then** the app says the code is no longer valid and asks for a new one.
3. **Given** a node that is still syncing, **When** the user pairs, **Then** setup continues and
   says the app reads from a public RPC until the node catches up.
4. **Given** a paired device, **When** the operator revokes its token on the node, **Then** the
   next request fails and the app asks the user to pair again.

---

### User Story 2 - Every number says where it came from (Priority: P1)

The user sees balances and sends a payment. The header shows the source for each network: *Your
node*, *Your backup RPC* or *Public RPC*. A send names where the transaction was sent.

**Why this priority**: The value of Pro is knowing what the app talks to. A number with no source
is the failure this edition exists to remove.

**Independent Test**: Serve balances from the node, then stop the node. The same screen shows
balances from the public RPC within one polling interval, and the label changes.

**Acceptance Scenarios**:

1. **Given** a healthy paired node, **When** the portfolio loads, **Then** every value for the
   node's network is labelled *Your node*.
2. **Given** a signer the app drives (Ledger, Trezor, Sigil), **When** the user sends, **Then** the
   node broadcasts the signed transaction and the confirmation says so.
3. **Given** an extension or WalletConnect wallet, **When** the user sends, **Then** the
   confirmation says the wallet sent the transaction through its own connection. The app never
   claims the node sent it.
4. **Given** a read that fails on every source, **When** the screen renders, **Then** the value is
   shown as unreadable and never as zero.

---

### User Story 3 - The node is down and I can still reach my funds (Priority: P1)

The node is restarting, resyncing or behind head. The app moves to the user's backup RPC, or to
the public RPC, and says why. History shows as needing the node. When the node is back at head the
app returns to it without being asked.

**Why this priority**: A wallet that stops working when a home server reboots is not usable.

**Independent Test**: With the gateway answering 503, confirm balances load from the fallback, the
header names the source and the reason, and history shows *Account history needs your node*.

**Acceptance Scenarios**:

1. **Given** the gateway does not answer, answers 503, or reports a sync in progress, **When** the
   app next reads, **Then** it uses the fallback and shows the source and the reason.
2. **Given** the node's head is more than the network's threshold behind a public head, **When**
   the slow check runs, **Then** the app falls back until the node has caught up and stayed there
   for the settling period.
3. **Given** the node presents a different identity from the one stored at pairing, **When** the
   native app connects, **Then** it stops using that address, falls back, and asks the user to
   pair again. It never offers to accept the new identity.
4. **Given** the user turned the public fallback off for a network, **When** the node is down,
   **Then** the app shows nothing for that network and says why.
5. **Given** a public RPC answers 429, **When** the app reads, **Then** it backs off with jitter
   and shows *Public RPC is limiting requests*.

---

### User Story 4 - Mini-apps and node tools (Priority: P2)

The user opens Apps and sees the curated catalog, and launches a package as they would in any
edition. An operator also sees node tools: status, metrics, logs and maintenance.

**Why this priority**: The owner decided mini-apps are part of Pro. Node tools are what an operator
gets from Pro that a plain wallet does not give them.

**Independent Test**: Launch a registry package and confirm it runs with the unchanged host object.
With a wallet-scope token, confirm no node tool is offered and no operator method answers.

**Acceptance Scenarios**:

1. **Given** the catalog's chain is not the node's network, **When** Apps loads, **Then** the
   catalog reads from that chain's fallback source and is labelled *not from your node*.
2. **Given** a package that needs a Chippr-run service, **When** the catalog renders in Pro,
   **Then** that package is not offered.
3. **Given** a wallet-scope token, **When** the user opens settings, **Then** node tools are absent.
4. **Given** an operator-scope token, **When** the user drains the node, **Then** the app asks for
   a confirmation on the device first and reports what the node answered.
5. **Given** any registry package, **When** it runs, **Then** it cannot obtain the session token
   and cannot call the gateway.

---

### User Story 5 - Account history from my own node (Priority: P2)

With the node's address index on, the activity view shows transactions the user's addresses sent
and received, including ones made in other wallets.

**Why this priority**: It is the one thing a user's own node can give that a public RPC cannot.
Pro is usable without it, so it follows the first three stories.

**Independent Test**: Against a node with the index on, an incoming transfer made from another
wallet appears in the activity view with its source labelled.

**Acceptance Scenarios**:

1. **Given** the index is on and covers the address, **When** activity loads, **Then** entries
   come from the node, newest first, in pages.
2. **Given** the index is off or the node is unavailable, **When** activity loads, **Then** it
   shows *Account history needs your node* and never an empty list presented as complete.
3. **Given** the index covers only part of the chain, **When** activity loads, **Then** the view
   states the covered range.

---

### User Story 6 - Away from home (Priority: P2)

On the user's own VPN the app reaches the node as it does at home. Without the VPN the app uses
the fallback and says so.

**Independent Test**: With the node unreachable, the app behaves as in story 3 and never prompts
for anything that would expose the node to the internet.

**Acceptance Scenarios**:

1. **Given** no route to the node, **When** the app starts, **Then** it uses the fallback with the
   source shown and retries the node on a slow timer.

---

### User Story 7 - A network my node does not serve (Priority: P3)

The user adds a second network. Pro reads it from a backup RPC they enter or from the public
default, and labels it *not from your node* wherever it appears.

**Acceptance Scenarios**:

1. **Given** an added network, **When** any value for it is shown, **Then** its source label is
   never *Your node*.

### Edge Cases

- The node's LAN address changes. The app cannot reach it, falls back, and asks for the new
  address. The node identity stored at pairing still recognises the node.
- The device does not trust the node's certificate. The web app loads behind a browser warning and
  cannot be installed. Setup explains how to trust the node's certificate authority once per device.
- The same device is paired twice. The node lists both sessions and the user revokes the old one.
- A user enters a backup RPC that answers with a different chain ID. It is refused (spec 069).
- The node serves a testnet and the bundle's mainnet build is opened, or the reverse. The app
  refuses to pair and names both networks.
- The app is opened with no node paired. It offers pairing, or a public-sources-only mode that
  says no node is in use.
- A build flag or a deep link reaches a surface that is off in Pro. The surface does not exist in
  the bundle, so there is nothing to render.

## Requirements *(mandatory)*

### Functional Requirements

**The tenant**

- **FR-001**: Pro MUST be a tenant manifest, `tenants/pro/`. Pro behaviour MUST be switched by the
  manifest and never by a check on the tenant's id.
- **FR-002**: The manifest MUST gain a network mode with two values. `api` means every call goes
  through the FairWins API (spec 119). `self` means the paired node first, then the user's backup
  RPCs, then the build's public RPC, with no FairWins API. Specs 119, 120, 122 and 123 apply their
  removals to `api` tenants only. Each gains a scope note when this spec is planned.
- **FR-003**: The manifest MUST be able to describe a tenant with no hosted origin. Pro is served
  by the user's node, so it has no `appUrl` on a Chippr domain.
- **FR-004**: A feature that is off in the manifest MUST be absent from navigation, routes and the
  bundle (spec 122 FR-003). Pro relies on this for every surface it leaves out.
- **FR-005**: Pro's first scope is: portfolio, send and receive, wrap, Protect (vaults, Verify,
  hardware wallets), Recovery, the address book with screening reads, mini-apps, node tools and
  network settings.
- **FR-006**: Pro MUST leave out, in the first release, every surface that needs a Chippr-run
  service: relayed intents and sponsored gas, passkey accounts, the member API and the membership
  assistant rail, Predict, Collect, perps, news, Bitcoin, bridge quotes, the platform subgraph,
  and uploads through the pinning proxy.
- **FR-007**: Wagers, pools and Predict MUST sit behind a manifest flag that is off in the Pro
  template.

**Public sources only**

- **FR-008**: A Pro build MUST contain no Chippr-run host: not in code, not in a default behind an
  unset variable, and not in its content security policy. A build gate MUST fail on one.
- **FR-009**: Every outside host a Pro build can reach MUST be a public source, MUST be listed in
  the build's manifest, and MUST be shown to the user in settings with what it is used for.
- **FR-010**: Pro MUST send nothing about the user to a Chippr server. It has no account, no
  telemetry and no analytics.

**Free and open**

- **FR-011**: Pro MUST NOT require a membership for any surface it ships, and MUST NOT charge a
  platform fee. A surface that charges through the `FeeRouter` stays out of Pro until it can run
  without that charge.
- **FR-012**: Pro's source and its build are public under the repository's licence. Nothing in Pro
  is unlocked by payment.

**Pairing and the node session**

- **FR-013**: The app MUST pair by QR code in the native shells and by typed address and short
  code in the web app, following the gateway contract of fukuii spec 039.
- **FR-014**: The session token and the node identity MUST be device-scoped, redacted at every
  display and log boundary, absent from backups, and never placed in a URL (the spec 069
  credential rules).
- **FR-015**: The native shells MUST verify the node's identity on every connection against the
  one stored at pairing, and MUST NOT relax cleartext rules for local addresses. The stored
  identity is the node's public key, so a reissued certificate for a new address still matches.
- **FR-016**: The web app MUST NOT claim to pin a certificate. It relies on the browser's own
  check. Setup MUST explain how to trust the node's certificate authority, and MUST state that the
  web app cannot be installed until the device trusts it.
- **FR-017**: An identity mismatch MUST stop use of that node address and ask the user to pair
  again. The app MUST NOT accept a new identity without a new pairing.
- **FR-018**: On iOS the app MUST explain Local Network permission before the system prompt, and
  explain how to grant it after a refusal.

**Sources and fallback**

- **FR-019**: Pro MUST extend the one endpoint seam, `resolveRpcEndpoints`, with the paired node
  ahead of the member override and the build default. It MUST NOT add a second seam.
- **FR-020**: Every read MUST carry the source that served it. The shell MUST show the current
  source for each network.
- **FR-021**: The app MUST leave the node when the gateway does not answer, answers 503, reports a
  sync in progress, fails the identity check, or is further behind a public head than the
  network's threshold. It MUST return when all of those clear for a settling period.
- **FR-022**: On a public or backup RPC the app MUST batch reads where the chain has a verified
  Multicall3, poll instead of subscribing, pause polling in the background, cache per block, and
  back off on rate limits. Multicall3 on ETC and Mordor MUST be confirmed by a live read before it
  is enabled there.
- **FR-023**: The app MUST NOT rebuild history with `eth_getLogs` scans on a public or backup RPC.
- **FR-024**: Setup MUST state that a public RPC operator can see the addresses the app asks about
  and the user's IP address. The user MUST be able to add their own backup RPC or turn the public
  fallback off for a network.
- **FR-025**: A failed read MUST stay a failed read and MUST NOT be shown as zero (spec 071).

**Signing and broadcast**

- **FR-026**: Pro sign-in MUST offer extension wallets, WalletConnect and hardware wallets. A
  hardware wallet MUST work as the account, with no other wallet connected. Passkey sign-in MUST
  be absent from a Pro build.
- **FR-027**: A transaction signed by a signer the app drives MUST be broadcast through the
  current source, and the confirmation MUST name it.
- **FR-028**: For an extension or WalletConnect wallet the confirmation MUST say the wallet sent
  the transaction through its own connection.
- **FR-029**: The node MUST never be asked to sign.

**History**

- **FR-030**: The account history contract MUST be written down once in this repository, as a
  public contract. The node's index implements it for Pro, and the Enterprise backend implements
  the same contract behind the FairWins API.
- **FR-031**: History MUST enter the activity ledger (spec 092) as one more source. With no index
  available it MUST show that history needs the node, and MUST state a partial range when the
  index reports one.

**Mini-apps and node tools**

- **FR-032**: The mini-app platform (spec 073) MUST be on in Pro with the host object unchanged.
  The catalog MUST read from its chain's current source and carry that source label.
- **FR-033**: A tenant MUST be able to leave named packages out of its catalog. Pro leaves out
  every package that needs a Chippr-run service.
- **FR-034**: Package bytes MUST come from public IPFS gateways, with more than one configured,
  and from a gateway on the user's own node when the user names one.
- **FR-035**: Node tools MUST be first-party screens built with the app, following the spec 093
  pattern, and MUST NOT be registry packages. They need an operator-scope token.
- **FR-036**: No registry package may read the session token or call the gateway. An action that
  changes the node MUST ask for a confirmation on the device.

**Setup and settings**

- **FR-037**: Pro MUST have its own first-time setup (connect the node, backup RPC, addresses, how
  you sign) that can be left and resumed, and its own settings panel (Node, Sources, Networks,
  Signing, History, Outside connections, Node tools, About).
- **FR-038**: The index switch belongs to the node. The app shows its state and, with an operator
  token, may ask the node to change it.

**The signed bundle**

- **FR-039**: A release MUST publish a Pro web bundle as a public release asset, holding a mainnet
  build and a testnet build, with a manifest of every file and its SHA-256.
- **FR-040**: The bundle MUST be signed with a keyless signature tied to this repository's release
  workflow, using public signing infrastructure. A verifier needs no Chippr key and no Chippr
  service.
- **FR-041**: The bundle MUST NOT depend on fukuii code, and fukuii MUST NOT depend on this
  repository's code. The only shared surface is two written contracts: the gateway protocol, owned
  by fukuii, and the account history contract, owned here. Each carries a version.
- **FR-042**: The bundle MUST carry its own content security policy for the node to serve. The
  policy names the app's own origin, the public hosts of FR-009 and the hosts the user added, and
  nothing else. It keeps `blob:` in `script-src` for mini-apps and never gains `https:` there.

### Key Entities

- **Node session**: the paired node's address, its identity, a session token and its scope
  (wallet or operator). Device-scoped.
- **Source**: where a read came from. One of *Your node*, *Your backup RPC*, *Public RPC*.
- **Fallback state**: per network, which source is in use and why the node is not.
- **Account history contract**: the request and response shapes for an address's activity, with a
  version, a covered range and an opaque cursor.
- **Pro bundle**: the signed archive of the two builds, its file manifest, its host list and its
  content security policy.

## Success Criteria *(mandatory)*

- **SC-001**: With the node stopped mid-session, balances keep showing within one polling
  interval, from a source labelled as public.
- **SC-002**: A first pairing on a phone, from turning Pro on to seeing balances, takes under five
  minutes for someone who knows their node's address.
- **SC-003**: A Pro build fails its gate if any Chippr-run host appears in the bundle or its
  policy. The shipped bundle has none.
- **SC-004**: With a healthy node and no added network, a session's only outside requests go to
  the node.
- **SC-005**: Anyone can verify a published bundle from public information alone, and a changed
  byte fails verification.
- **SC-006**: No registry package can reach the gateway in an automated test that tries.
- **SC-007**: The default tenant's build is byte-for-byte unchanged by Pro's manifest keys.

## Delivery

| Order | Slice | Depends on |
| --- | --- | --- |
| 1 | The account history contract, published here | nothing |
| 2 | Manifest network mode, absent-when-off features, the no-Chippr-host gate, `tenants/pro/` | spec 122 FR-003 |
| 3 | The node session, the source layer on `resolveRpcEndpoints`, the fallback state machine, source labels, public-RPC tuning | fukuii 039 gateway |
| 4 | Sign-in for Pro: hardware wallet as the account, no passkey, honest broadcast wording | 3 |
| 5 | First-time setup and the settings panel | 3 |
| 6 | The signed bundle in the release workflow | 2 |
| 7 | History as a ledger source | 1, fukuii 039 index |
| 8 | Mini-apps in Pro: catalog source label, catalog filter, more than one gateway | 2 |
| 9 | Node tools | fukuii 039 operator methods |
| 10 | Native shells: QR pairing, identity check in native code, Local Network permission | 3 |

The Enterprise backend's implementation of the history contract is tracked in the private
repository and is out of scope here.

## Assumptions

- The user's node is fukuii with spec 039 enabled. Other clients are out of scope.
- The public RPC defaults already in `config/networks.js` are public sources and stay.
- WalletConnect uses its public relay. The project id is public configuration.
- On-chain reads of public contracts (screening sources, price feeds, the mini-app registry) are
  public sources.
- Passkey smart accounts, sponsored gas and the assistant return only when they have a source that
  is not a Chippr-run service.
- Remote access is through the user's own VPN. Pro adds no relay, tunnel or port forwarding.
- A full block explorer is out of scope.

## Open Questions

1. **Wagers, pools and Predict in Pro.** Off in the template as written. The owner decides whether
   Pro turns them on.
2. **Native app distribution.** A Pro mode in the existing store apps, or separate listings.
3. **A public-sources-only mode with no node.** The edge case above assumes it exists. It could
   also be left out, so that Pro always needs a pairing.
4. **Swap in Pro.** It needs no Chippr service, but it charges through the `FeeRouter`. FR-011
   leaves it out until it can run without that charge.
5. **Encrypted backup.** With the pinning proxy out, backup is local only in the first release.
   The alternative is a pinning service the user supplies.
