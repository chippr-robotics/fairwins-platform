---
name: fairwins-sprint-plan
description: Start a FairWins weekly sprint — review the shared backlog, carry over the last sprint's unfinished commitments, choose and size this week's commitment, route each item to its specialist agent, and record it with the backlog's `sprint` field. Use at the start of each week (after the previous sprint's close and retro), when asked to "plan the sprint", "what are we doing this week", or to re-plan mid-week after a P0. Produces the sprint's commitment in the backlog and a short plan note; does not start the work.
---

# Sprint planning

A FairWins sprint is one ISO week (`YYYY-Www`, e.g. `2026-W49`). It starts with this plan, runs
feature work into `staging`, and ends with one `staging` → `main` promotion
(`fairwins-sprint-close`), followed by the retro (`fairwins-sprint-retro`). The full cadence is in
`docs/developer-guide/sprint-cadence.md`. Usually run by the main session with `conductor`.

Backlog CLI and rules: `.claude/skills/fairwins-backlog/SKILL.md` (alias `backlog` below).

## Inputs

- `W` — the sprint id. Default: the current ISO week (`date -u +%G-W%V`).
- The previous sprint's retro (`$FAIRWINS_EVALS_DIR/suites/<prev>/retro.md` § Carry-over, in the private chippr-tf-modules `evals/fairwins/`) if one ran.
- Anything the user names as this week's goal. Their goal outranks backlog order.

## 1. Read the state (🟢 read-only)

```bash
git fetch origin staging main
backlog list --sprint <prev W>              # what was committed last week
backlog list --priority P0 --priority P1    # what must happen
backlog list --status blocked               # what waits on someone
backlog list                                 # everything live; STALE claims are flagged
gh pr list -R chippr-robotics/fairwins-platform --state open --base staging   # work already in review
git log --oneline origin/main..origin/staging | wc -l                         # unreleased work
```

Also check: an open `release-drift` issue or an unmerged back-merge PR (the sprint cannot close
cleanly until it is merged — put it first), and any red required check on `staging`.

## 2. Carry over

For every item committed to the previous sprint that is not `done`:
- **in review** → keep it in `W` (it should land early);
- **in progress with a live claim** → keep it in `W` and note what remains;
- **untouched** → it competes again in step 3; do not auto-carry it;
- **STALE claim** → list it for the user (finished, abandoned or live?). Taking over another holder's
  stale claim is their call, not yours.

## 3. Choose the commitment

Order: P0 first (always in), then the user's stated goal, then P1 by dependency order, then P2 that
unblock P1s. Respect `depends_on` — an item whose dependency is not done cannot be committed unless
the dependency is too.

**Capacity** is what was actually *done* last sprint (`backlog list --all --sprint <prev W>`, count
`done` by size, with S=1, M=2, L=4), not what was committed. Commit at most that, and leave ~20% slack
for review fixes and the close-out. An `L` item that cannot finish in a week is split into
sub-items first (one PR each) — the split usually changes the plan.

For every committed item, decide before work starts:
- **Owner agent(s)** — route with `.claude/agents/README.md` § Routing; money/keys/custody items
  name their opus specialist, and every code item ends in `witness`.
- **Needs a spec?** Funds, access control or oracle resolution: always (constitution). A spec item
  starts with its reservation PR (`docs/developer-guide/multi-agent-workflow.md` §4) — reserve early,
  the collision window is however long the PR sits open.
- **Testable acceptance** — one line saying what proves it done. If you cannot write it, the item
  goes to `/speckit-clarify` or a question to the user, not into the sprint.

## 4. Record it

```bash
backlog sprint B-012 <W> --reason "sprint plan: <goal>"     # each committed item
backlog priority B-019 P1 --reason "sprint <W> commitment"   # P1 = this sprint's commitment
backlog add --title "..." --priority P1 --area <area> --size M --sprint <W>   # new work found while planning
```

Priority and sprint changes that override someone else's triage, drops, and stale-claim takeovers are
the user's call: list them, do not apply them unasked.

## 5. Plan note (what you report)

```
SPRINT      <W>, <dates>, freeze target: <day> (default: Friday 18:00 UTC)
GOAL        one sentence
COMMITTED   id · title · size · owner agent(s) · acceptance       (P0/P1 first)
CARRIED     ids carried from <prev W> and why
AT RISK     items with unmet dependencies, open questions, or no owner
DECISIONS   what waits on the user (stale claims, drops, priority overrides)
```

Do not start implementing in the planning task. Each committed item is claimed by whoever picks it
up, at the moment they start (`backlog claim`).
