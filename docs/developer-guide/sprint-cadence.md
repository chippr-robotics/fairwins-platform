# Sprint cadence

FairWins work runs in **weekly sprints**. A sprint is one ISO week (`2026-W49`): planned on the
first working day, worked into `staging`, frozen at the end of the week, and closed by **one
`staging` → `main` promotion** — which is what mints the release version (spec 076). After the
release, a retro tests what the sprint taught us against the agents that did the work.

The cadence is adopted from fukuii, where it already runs (its `marshal`/`crier` agents, its
`tracker` backlog and its sprint retro), and adapted to this repo's release train, which cuts on
`main` rather than on `staging`.

```
 Mon                          Fri 18:00 UTC                   after the back-merge
  │ PLAN                       │ FREEZE → CLOSE                 │ ANNOUNCE      RETRO
  ▼                            ▼                                ▼
fairwins-sprint-plan ──work──▶ fairwins-sprint-close ─────────▶ fairwins-release-announcement
  backlog: commit items          promotion PR (yes) → release     (crier, drafts only)
  to sprint W, route to          → record PR (yes) → back-merge
  specialists                    → backlog close-out              fairwins-sprint-retro
                                 (conductor)                       agent A/B, backlog prune,
                                                                   carry-over → next PLAN
```

## The pieces

| Piece | Where | Who |
|---|---|---|
| Shared backlog — claims, priority, sprint | `backlog.yaml` on `chippr-robotics/chippr-tf-modules@tracker-fairwins` (private); CLI + rules in `.claude/skills/fairwins-backlog/` | everyone |
| Plan the week | `.claude/skills/fairwins-sprint-plan/` | main session + `conductor` |
| Close the week through the release train | `.claude/skills/fairwins-sprint-close/`, procedure of record `docs/runbooks/release-and-promotion.md` | `conductor` |
| Tell people what shipped | `.claude/skills/fairwins-release-announcement/` | `crier` |
| Improve the agents from the week's work | `.claude/skills/fairwins-sprint-retro/`; the eval suites and ledger are internal and live in the private `chippr-tf-modules` under `evals/fairwins/` | main session |
| Private copies of the agents and skills | `chippr-tf-modules/agent-kit/fairwins/` (kept in step by `agent-kit/sync-fairwins.sh`), for reuse on other projects | main session, at each retro |
| Coordination protocol | `docs/developer-guide/multi-agent-workflow.md` | everyone |

## Rules that make the cadence work

- **Claim before you start; heartbeat while you hold.** The backlog claim is the claim; a claim nobody
  refreshes turns STALE in 24 h.
- **The freeze is a SHA, not a feeling.** The close names the `staging` commit it promotes; anything
  merged after it is next week's.
- **Predict the version before promoting.** `scripts/release/version.js --explain` at the freeze SHA;
  a surprise version is a stop.
- **One-way doors wait for a human yes**: merging a promotion or a release-record PR, tags, release
  dispatches, and anything published or posted. Standing permission to merge green feature PRs does
  not extend to them.
- **The retro changes agents only through a blind A/B win**, and changes skills when the cadence
  itself went wrong. Agent and skill edits land as a PR to `staging`; the suite and retro land in the
  private repo.
- **Public code and agents, private admin.** Code, skills and agent files are public here, and also
  copied to the private repo for reuse elsewhere; the backlog and the eval suites (gold answers,
  retros) are internal and private. A public PR names a backlog id, never its notes. Nothing anywhere describes the private
  backend or an undisclosed security issue.

## Starting the cadence

1. `git remote add tracker https://github.com/chippr-robotics/chippr-tf-modules.git` in each clone,
   and `export FAIRWINS_NODE=<host>` (see the backlog skill).
2. The first sprint is planned from the issues and specs in flight; the first retro needs an explicit
   `--from` (there is no ledger row yet).
