# The monorepo: workspaces, packages, and the task graph

Spec 075. One root lockfile, 9 workspace members, and a Turborepo task graph over the npm scripts
that already existed.

## Layout

| Directory | Package name | Kind |
|---|---|---|
| *(root)* | `prediction-dao-research` | root project + contracts |
| `frontend` | `frontend` | host app |
| `frontend/miniapps/token-mint` | `@fairwins/miniapp-token-mint` | on-chain-committed package |
| `frontend/miniapps/clearpath` | `@fairwins/miniapp-clearpath` | on-chain-committed package |
| `services/relay-gateway` | `fairwins-relay-gateway` | service |
| `subgraph` | `prediction-dao-research-subgraph` | indexer |
| `tools/miniapp-build` | `@fairwins/miniapp-build` | shared build preset |
| `packages/intent-types` | `@fairwins/intent-types` | shared EIP-712 structs + actions |
| `packages/abi` | `@fairwins/abi` | **generated** contract ABIs |

`contracts/` is deliberately **not** a member. It is not an npm package — it is the root project's
single compilation unit, and it cannot be split: `paths.sources` is one directory, `.solcover.js`
documents that excluding `contracts/test/` collapses `WagerRegistry` coverage to ~5%, and
`FACET_PAIRS` needs both registry facets compiled together.

## Day-to-day

```bash
npm install                 # ONE install covers every workspace
npm run deps:reinstall      # the ONLY reliable recovery — see "Traps" below
npm run check:deps          # version skew, phantom imports, platform binaries
npm run codegen:abis        # regenerate packages/abi from compiled artifacts
npm run check:abis          # fail if the committed ABIs are stale

npm test --workspace fairwins-relay-gateway
npm run build --workspace @fairwins/miniapp-token-mint
npm ci --workspace <name> --include-workspace-root=false   # scoped install (CI)
```

## The task graph

`turbo.json` declares inputs and outputs so unchanged work is skipped. Targets wrap existing npm
scripts; Turborepo does not replace them.

```bash
npx turbo run check:abis check:deps tenants:validate check:storage-layout
npx turbo run test --filter=fairwins-relay-gateway
npx turbo run build --filter=...[origin/main]     # only what the diff touches
```

Verified behaviour (measured, not assumed):

- a **content** change to a `.sol` moves `//#compile` and `//#check:abis` — `touch` alone does not,
  because Turborepo hashes content, not mtimes
- a docs-only change re-runs nothing
- `//#check:storage-layout` is **never cached** — it reads `.openzeppelin/` (produced only by real
  on-chain transactions, unregenerable), `deployments/`, and takes a lockfile on
  `cache/validations.json`. A safety gate that has already reported success while checking nothing
  must actually execute.
- `cache/**` is an **output** of `//#compile`, because `cache/validations.json` is an *input* to the
  storage-layout gate rather than a discardable artifact
- `//#test:coverage` is an independent root, not a dependent of `//#compile` — `.solcover.js` sets
  `configureYulOptimizer`, so a coverage run cannot share the artifact cache
- an **exported** environment variable listed in `globalEnv` moves the cache key

### Known limitation: `.env` is invisible to the cache key

`hardhat.config.js` runs `dotenv.config()` **inside** the task process, after Turborepo has already
computed the hash. `globalEnv` only covers variables exported in the caller's shell.

**Confirmed empirically**: editing `AMOY_RPC_URL` in `.env` left the `//#test` hash unchanged —
and that variable switches the default test chain from a clean 1337 to an Amoy fork. So
`//#test` cache hits were **not sound** in a tree with a `.env` that sets a build-relevant variable.

**FIXED (#1036/#1074).** `.env*` and `frontend/.env*` are now `globalDependencies`, so the dotenv
FILES are hashed by content and an edited `AMOY_RPC_URL` invalidates `//#test` instead of silently
switching the test chain behind a cache hit. `--force` is no longer required for this.

Two things worth keeping straight, because they are what made the original defect confusing:

- `globalEnv` and a dotenv file are **different channels**. `globalEnv` hashes what is already
  exported into Turborepo's own process; it was never wrong, it simply does not observe a value
  that `dotenv.config()` or Vite's `loadEnv()` reads *inside* the task. Both entries are kept.
- Turborepo hashes a `globalDependencies` path **even when the file is gitignored**, and an
  **absent** file is not an error — just a different hash. That is why this works locally without
  affecting CI, which has no `.env`.

The trade-off is deliberate: any `.env` edit now busts the whole cache rather than one task. That
is a false **miss**, which is the safe direction — an undeclared input in Turborepo produces a
**wrong cache hit, not an error**.

### Outside the graph entirely

Cypress, Slither, Medusa, Manticore, Matchstick (Docker-only on this host), mkdocs,
cloudbuild/gcloud, and every deploy/verify path. Roughly half the pipeline's toolchains are not npm
scripts. Any claim of "one task graph for the repo" would be false.

`deploy-contracts.yml` also has **no test dependency**, so the graph must not become the sole merge
gate while a commit can still deploy without its tests having run.

## Traps

**Never recover an install with `npm install`.** npm/cli#4828 silently drops
the build's native binding — currently `@rolldown/binding-linux-x64-gnu` — from *both* `node_modules` and `package-lock.json` on an incremental
install; every Vite build then dies, including the mini-app release path whose bytes are
keccak-committed on-chain. It happened four times during this conversion. Re-running `npm install`
cannot fix it — the lockfile is already wrong, so npm reports "up to date". Use
`npm run deps:reinstall`. `npm run check:deps` fails on a lockfile missing the binary.

**Anything contributing Solidity source is pinned exactly.** A caret range makes deployed bytecode a
function of when the lockfile was last resolved. `@chainlink/contracts` floating 1.3.0 → 1.5.0
changed `ChainlinkFunctionsOracleAdapter`'s bytecode; only the byte-diff gate caught it.
`test/config/CompilerTargets.test.js` fails on a floating range.

**The mini-app bytes follow the BUNDLER, not vite, so rolldown is held by an override.** Measured
2026-12-25 on one source tree: vite 8.3.8 on rolldown 1.2.8 reproduces all nine committed files;
the same vite on rolldown 1.2.19 changes `entry.js` and `manifest.json` in two of three packages.
The root `overrides` therefore pins `vite` ▸ `rolldown` to `1.2.8`, which let vite take its
dev-server security fixes (it declares `~1.2.18`) without moving a byte that is keccak-committed
on-chain. That combination is below vite's declared floor: it is what the mini-app build, the
frontend build, the dev server and the test suites were run on, and it is the first thing to
suspect if vite misbehaves. Removing or raising the hold is the toolchain byte move of
`docs/runbooks/miniapp-registry-operations.md` §7.1 (baseline re-record, version bump, re-publish
and re-approval on each cohort, issue #1707) — never a routine bump. The manifests declare vite
as `~8.3.8` for the same reason: a full re-resolve keeps rolldown where the override puts it, and
a caret would let vite float to a minor that expects a much newer bundler than the one held.
`npm run check:deps` enforces both halves: the lockfile must carry the held version, and the
locked vite must declare a rolldown range on the same major.minor as the hold.

**A shared package must be resolvable by plain Node** — extensioned imports and an explicit
`exports` map. `frontend/src` has ~2,966 extensionless imports while the gateway is Node ESM, and
that asymmetry is precisely why the EIP-712 structs stayed duplicated for so long.

**A child workspace has no `node_modules/.bin`.** Everything hoists to the root.

**Every member is symlinked into the root `node_modules` by name**, so a package became importable
by name from the host. `packageBoundary.test.js` rejects that direction.

See also the `monorepo-workspace` and `monorepo-verify` skills.
