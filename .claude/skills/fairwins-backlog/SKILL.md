---
name: fairwins-backlog
description: The shared FairWins backlog — find, claim, heartbeat, update and close work items in `backlog.yaml` on the `tracker-fairwins` branch of the private chippr-robotics/chippr-tf-modules repo, which is how agents and hosts coordinate who is doing what, at what priority, in which weekly sprint. Use before starting any work item (claim it), at every status change, when you find follow-up work (add it), when asked "what should I work on" or "what's in this sprint", and at sprint plan/close/retro. Covers the CLI, the claim rules, privacy, and the compare-and-swap lock.
---

# The shared backlog

All engineering work lives in one backlog: `backlog.yaml` (+ `archive.yaml`) on the `tracker-fairwins` branch of
**chippr-robotics/chippr-tf-modules** — a PRIVATE repo, so items may name private work, but see
§Privacy. **Claim an item before you start it, keep its status current at each transition, heartbeat
while you hold it, and add what you find before your task ends.**

**Why a backlog and not just issues:** several hosts (this workstation, dev-node, cloud sessions) and
their subagents work at once. A claim with a heartbeat is the one record every host can read and lock,
and — unlike a status label — a claim nobody refreshes turns visibly STALE after 24 h instead of
reading "in progress" forever. GitHub issues stay the place for discussion, bug reports and
`Closes #N`; a backlog item links its issue and PR.

The CLI is `.claude/skills/fairwins-backlog/scripts/backlog.py` (Python stdlib + PyYAML; `python3-yaml`
or `pip install pyyaml`). It is deliberately not an npm package: adding an npm dependency re-resolves
the root lockfile (spec 075).

**It is a vendored copy of the org's shared backlog CLI**, whose source of truth is
`ways-of-working/tools/backlog/` in chippr-tf-modules (one CLI for every project; fukuii uses the same
one on `tracker-fukuii`). Never edit `backlog.py`, `test_backlog.py` or `README.md` in this skill: change
them there, merge, then refresh. `SOURCE_SHA` records the commit the copy came from.

```bash
S=.claude/skills/fairwins-backlog/scripts
$S/vendor.sh ../chippr-tf-modules            # refresh from origin/main
$S/vendor.sh --check ../chippr-tf-modules    # exit 1 if the copy has drifted
python3 -I $S/test_backlog.py                 # its tests (not `-m unittest`)
```

It infers the project (`fairwins`) from this clone's `origin`; pass `--project fairwins` (or set
`BACKLOG_PROJECT=fairwins`) when running it from anywhere else. It refuses to write when the `tracker`
remote does not point at chippr-tf-modules, unless you name the remote explicitly (`--remote` or
`FAIRWINS_TRACKER_REMOTE`). Cross-project references are written `fukuii:B-596`.

## Setup, once per clone and host

```bash
# the tracker lives in another repo; reach it through a named remote in this clone
git remote add tracker https://github.com/chippr-robotics/chippr-tf-modules.git
export FAIRWINS_NODE=workstation      # or dev-node, cloud-<name>: letters, digits, '.', '_', '-'
export FAIRWINS_AGENT=main            # optional default for claim --agent
alias backlog='python3 -I .claude/skills/fairwins-backlog/scripts/backlog.py'
```

The CLI never touches your checkout: it reads with `git cat-file` and writes with plumbing
(`hash-object`, `mktree`, `commit-tree`), so your working tree, index, HEAD and branches stay as they
are. Only `refs/remotes/tracker/tracker-fairwins` moves.

## The cycle

| Step | Command | Status after |
|---|---|---|
| Find work | `backlog list [--priority P1] [--sprint current] [--mine]`, `backlog show B-012` | |
| Claim before you start | `backlog claim B-012 --agent keel --branch fix/x` | claimed |
| Start | `backlog status B-012 in-progress` | in-progress |
| Open the PR | `backlog status B-012 review --pr 1750`; the PR body has `Backlog: B-012` | review |
| It merges | `backlog done B-012 --pr 1750` | done |
| Stop without finishing | `backlog release B-012 --reason "..."` | open |
| Cannot proceed | `backlog status B-012 blocked --note "waits for #1747"` | blocked |
| Not worth doing | `backlog drop B-012 --reason "..."` | dropped |
| Found more work | `backlog add --title "..." --priority P2 --area frontend [--size M] [--issue N] [--sprint 2026-W49] [--note ...]` | open |
| Re-triage | `backlog priority B-012 P1 --reason "blocks the promotion"` | unchanged |
| Commit to a sprint | `backlog sprint B-012 2026-W49 --reason "..."` (`--clear` to uncommit) | unchanged |
| Record a finding | `backlog note B-012 --text "repro: ..."` | unchanged |

- **Claim first.** `claim` exits 3 when someone else holds a live claim and prints who and since when.
  Pick another item or ask the holder. Never work an item another holder has claimed.
- **Subagents:** the main session claims for the work it delegates, with `--agent` naming the
  specialist (`keel`, `glass`, `conductor`, …). A subagent running as its own session claims for itself.
- **Heartbeat at least daily** while you hold anything: `backlog heartbeat`. A claim with no heartbeat
  within 24 h is STALE; another holder may take it with `claim --force`, which says so in the commit.
  `--force` never takes a live claim.
- **Before your task ends,** add every follow-up you found (deferred review nits, a flaky test, a gap)
  and release or close what you hold.
- **One item per logical unit,** roughly one PR. One-line title; notes at most 3 lines; detail goes in
  the PR, issue or spec. `refs` holds old ids and cross-repo refs (`tf-modules#21`); `depends_on`
  when an item cannot start earlier.
- **Priority and sprint are triage, not ownership.** Anyone may change them, claimed or not, with a
  reason (it lands in the notes). Priorities: **P0** blocks production or risks member funds;
  **P1** production readiness or this sprint's commitment; **P2** should be done; **P3** polish.
- **Never delete or reuse an id.** Close it as `dropped` with a reason.
- **`done` needs the merge.** Close an item when its PR merged into `staging` (cite it), not when the
  PR opened. If the PR said `Closes #N`, read the issue back — `close-linked-issues.yml` closes it on
  the staging merge.

## Issues, specs and the backlog

- **A spec number is still claimed by MERGING a reservation PR** (`npm run check:specs`); the backlog
  item for a spec links it with `links.spec: specs/NNN-slug` once the number is merged, never before.
- **Bugs and external reports start as issues.** Triage adds a backlog item that links the issue.
- **Delegated work** is a backlog item per specialist hand-off (or a sub-issue when the discussion
  needs one) — not a line in a chat.

## Privacy

The tracker repo is private, but `fairwins-platform` is public and PR bodies reference item ids, so:
never put credentials, key material or member data in an item; never describe an undisclosed security
issue (keep a neutral placeholder; `check` rejects advisory ids); and a public PR body names the item
id only, never its private notes.

## How the lock works

A write is compare-and-swap through `git push`: fetch `tracker`, re-read and check the item, commit,
push. A rejected push means someone moved first, so the CLI fetches and checks again, at most 5 times
with backoff. It never force-pushes. Exit codes: 0 done; 1 error (git, network, invalid backlog);
2 usage; 3 refused (another holder, not the holder, a forbidden transition).

Hand edits in the GitHub web UI on `chippr-tf-modules@tracker-fairwins` are fine — keep the schema (run
`backlog check` after), keep ids, keep notes short.

## Views

`backlog render --out <dir>` writes a markdown page: counts by status and priority, **this sprint**
(committed vs done), what is claimed (holder, agent, heartbeat age, STALE badge), review/blocked, open
items by priority, and recently done. There is no public site for it — the tracker is private.

## Prune at each retro

`backlog prune --dry-run`, then `backlog prune`: done and dropped items move to `archive.yaml`; their
ids stay taken and `show`/`list --all` still find them.
