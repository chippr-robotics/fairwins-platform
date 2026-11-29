---
name: fairwins-sprint-retro
description: Weekly sprint retrospective that improves the FairWins subagents (.claude/agents/*.md) from the work the sprint actually shipped. Reviews every PR in the sprint's range, turns real problems into an eval suite of agent tasks (diagnose, impact, review, route, implement) with gold answers taken from what merged, proposes evidence-backed edits to the agent files, and blind A/B tests each candidate against the baseline on the new suite plus every earlier suite, keeping only edits that win. Ends with the backlog review and carry-over for the next sprint. Use after each sprint's close (promotion + back-merge), or when asked for a sprint retro, an agent-file review, or agent evals. Spends real usage — always asks for the budget first.
disable-model-invocation: true
user-invokable: true
argument-hint: "<sprint id, e.g. 2026-W49> [--from REF] [--to REF] [--budget USD]"
---

# Sprint retro

Run after `fairwins-sprint-close` has promoted, released and back-merged. Output: a tracked eval
suite and retro for the sprint, a PR to `staging` carrying only agent-file edits that won a blind A/B
test, and a clean backlog for the next sprint. Ported from fukuii's `fukuii-sprint-retro`; the
scripts and decision rule are the same, the routing and gates are FairWins'.

```
1 REVIEW ──▶ 2 GENERALIZE ──▶ 3 PROBE + PROPOSE ──▶ 4 A/B ──▶ 5 ITERATE ──▶ 6 LAND ──▶ 7 BACKLOG
  PRs,         tasks + gold      baseline on the        A=HEAD    winner is the    retro, suite,     review, close
  lineage,     answers           new suite; edits       B=cand.   new baseline;    ledger, agent     merged, prune,
  lint                           with evidence          blind     ≤3 rounds        edits, PR         carry-over
```

Everything runs from the fairwins-platform repo root. Scripts: `.claude/skills/fairwins-sprint-retro/scripts/`
(call with `python3 -I`).

**The evals are internal admin and live in the PRIVATE repo**, `chippr-robotics/chippr-tf-modules`, under
`evals/fairwins/` (layout and task schema: its `README.md`). Point the scripts at a local clone, and keep
trial runs OUTSIDE it — a trial that can walk up from its snapshot into the suites can read the gold:

```bash
export FAIRWINS_EVALS_DIR=../chippr-tf-modules/evals/fairwins     # suites, ledger (the sibling clone is the default)
export RUNS=${FAIRWINS_EVALS_RUNS:-$HOME/.cache/fairwins-evals/runs}  # never inside either repo
```

| Path | Tracked | Holds |
|---|---|---|
| `$FAIRWINS_EVALS_DIR/suites/<W>/tasks/*.json` | private repo | the sprint's tasks, with gold answers |
| `$FAIRWINS_EVALS_DIR/suites/<W>/retro.md` | private repo | findings, proposals, A/B tables, verdicts, carry-over |
| `$FAIRWINS_EVALS_DIR/ledger.tsv` | private repo | one row per retro; its `to_sha` is the next retro's `--from` |
| `$RUNS/<W>/` | nowhere (local cache) | snapshots, transcripts, trials, grades, candidates |

Because the evals are private, a retro may cite the private tracker and private specs where they explain a
finding. Tasks are still built from fairwins-platform PRs (that is the code the agents work on), and nothing
private goes into an agent file or skill, which are public.

## Phase 0 — scope and budget (ask before spending)

1. `W=<sprint id>`. Range: `--from` = the last ledger row's `to_sha`. **The first retro has no row:
   `--from` is required** (use the previous promotion's freeze SHA, e.g. the parent of the last
   promotion merge on `main` as seen from `staging`). `--to` = this sprint's freeze SHA (from the close
   report), not a moving `origin/staging`.
2. Default caps, overridable by the user: ≤ 12 new tasks (≤ 2 `implement`), ≤ 8 regression tasks per
   agent from earlier suites, 2 reps per arm, ≤ 3 rounds, `budget_usd` 3 per trial, grader `opus`.
3. Estimate before Phase 3: `tasks × 2 arms × reps × (≈ $1–3) + grades (≈ $0.3 each)` per round. State
   the figure and get the user's go-ahead. Trials are headless `claude -p` runs under the session's
   auth (`claude auth status`): on a subscription the dollar figure is an estimate but the runs draw
   down the plan's usage window, which a big round can exhaust for the user's other sessions; on an
   API key they are real charges. **An exported `ANTHROPIC_API_KEY` wins over the subscription
   login**: check `claude auth status`, and on a subscription run `run_trial.py` and `grade.py` under
   `env -u ANTHROPIC_API_KEY` (2026-W48: a credit-less key refused every trial).

## Phase 1 — review the sprint's PRs

```bash
S=.claude/skills/fairwins-sprint-retro/scripts; mkdir -p $RUNS/$W $FAIRWINS_EVALS_DIR/suites/$W/tasks
python3 -I $S/sprint_prs.py --from <from> --to <freeze> --json > $RUNS/$W/prs.json
python3 -I $S/sprint_prs.py --from <from> --to <freeze> | less      # the table
python3 -I $S/agent_lint.py                                          # stale refs in agent files
```

`sprint_prs.py` walks `--first-parent`, skips release records, back-merges and `[skip release]`, and
gives per PR: kind, owning agents (roster routing), `money` (a value path changed), size, tests added,
and **`fixes_lines_of`** — for a fix PR, the sprint PRs whose source lines it rewrote. A pair is a
**candidate**: triage each as **DEFECT** (the originator shipped the bug), **EXTENSION** (planned next
step) or **PRE-EXISTING**. Only DEFECT pairs seed `review` tasks; the fix PRs still make good
`diagnose` tasks.

Read the work, not titles: `gh pr view N --json body,reviews,comments`, and the review threads of
lineage originators, fix PRs, reverts and the largest PRs — a reviewer's correction is a rule an agent
missed. With > 30 PRs, split by spec/area across ≤ 3 `Explore` agents, asking for a table.

Write the first half of `$FAIRWINS_EVALS_DIR/suites/$W/retro.md`:
1. **At a glance** — range, PRs by kind, agent load, money-path PRs.
2. **Shipped defects** — each DEFECT pair: what went wrong, how it was found (test, review, live,
   follow-up), the owning agent, and whether its file has a rule that should have caught it.
3. **Review corrections** — recurring asks (≥ 2 = a pattern).
4. **Roster gaps** — feat/fix PRs no specialist owns; new subsystems no agent file mentions.
5. **Agent-file staleness** — `agent_lint.py`, triaged.
6. **What went right** — practices in clean PRs worth writing down.
7. **Process** — what the cadence itself got wrong this week: missed freeze, surprise version, stale
   claims, carried items. These become `fairwins-*` skill fixes, not agent edits.

## Phase 2 — generalize the sprint into tasks

One task = one agent, one capability, at the commit **before** the work (`base_sha` = the PR's parent),
with gold from what merged. Schema: `$FAIRWINS_EVALS_DIR/README.md`.

| Type | Source | The agent is asked to | Gold |
|---|---|---|---|
| `review` | DEFECT originators; PRs whose reviewers found blockers | review the uncommitted change (pre-review head: `git fetch origin pull/N/head`) | the defect the fix or reviewer found |
| `diagnose` | fix PRs | find the root cause of a symptom, read-only | the fix's files and cause |
| `impact` | feat PRs, money paths first | produce the impact analysis before implementing | the files touched; invariants kept |
| `route` | a sample of PRs, all areas | name the agent(s), given only the roster + descriptions | the owning agents |
| `implement` | ≤ 2 small PRs whose new tests stand alone | make the change | the PR's own tests pass (`check_cmd`) |

Cover every agent that owned ≥ 3 sprint PRs. `route` tasks are cheap and the only test of a
`description:` edit — include ≥ 5. An `implement` task's `check_cmd` must be **scoped** (a named
vitest file, one Hardhat test file) — never the unscoped frontend suite, which OOMs locally — and must
install what it needs (snapshots carry no `node_modules`).

**Generalize** — the prompt states what the user knew then (symptom, log line, goal, spec section),
never the PR/issue number, a backlog id, the fix's new identifiers, or the answer's file list.
`leak_markers` lists what a trial must not search for (`#NNNN`, the fix sha prefix, identifiers the fix
introduced). `rubric`: 3–6 concrete, checkable items. `protocol`: the agent-file and CLAUDE.md rules the
trial must keep (e.g. `keel`: impact analysis before any edit; `witness`: no source edits;
`conductor`: no 🔴 step without a yes). `must_not`: disqualifying strings.

**Check each task with a second agent** (not its author): answerable from the snapshot alone? does the
prompt give the answer away? is the gold what merged? Fix or drop.

## Phase 3 — probe the baseline, then propose edits

```bash
R=$RUNS/$W/r1; mkdir -p $R/A $R/B
for f in .claude/agents/*.md; do git show HEAD:$f > $R/A/$(basename $f); done
python3 -I $S/make_router.py --agents $R/A > $R/A/router.md      # route tasks run as the router
python3 -I $S/run_trial.py --task <task.json> --agent-file $R/A/<agent>.md --arm A --rep 1 --out $R
```

Keep the suite discriminating: at most a third may be tasks the baseline aces (anchors); if it aces
nearly everything, the tasks are too easy or leak — harden prompts before proposing anything.
`--model sonnet` is fine for a cheap probe.

Read the failing transcripts, then write `retro.md` § Proposals, each with: **agent/section + minimal
unified diff**, **evidence** (≥ 1 PR, lineage pair, review comment or probe failure; ≥ 2 for a new
standing rule), **hypothesis** (behaviour + task ids it should flip). Rules: generalize — a rule, a
check, a pointer, never a fact about one PR and **never a task's gold**; remove as well as add (an edit
over 40 lines deletes something); a `description:` edit needs `route` tasks; the opus agents' hard-stop
rules (`keel`, `augur`, `custos`, `latch`) are kept verbatim — propose around them. One candidate file
per agent per round in `$R/B/`.

## Phase 4 — A/B test

For each agent with a candidate: its tasks in this suite plus up to 8 from earlier suites (newest
first) — the regression suite.

```bash
python3 -I $S/run_trial.py --task T --agent-file $R/A/<agent>.md --arm A --rep N --out $R
python3 -I $S/run_trial.py --task T --agent-file $R/B/<agent>.md --arm B --rep N --out $R
python3 -I $S/grade.py --task T --run $R --rep N                 # blind, once both arms exist
python3 -I $S/score.py --run $R --tasks $FAIRWINS_EVALS_DIR/suites --current-sprint $W
```

`score.py` prints `VERDICT: ACCEPT B | KEEP A` with its checks (margin, no new hard failures, no
regression loss, cost). A (task, rep) is decided by hard failures, then rubric, then false claims and
protocol violations, then FILES F1; the grader's bare preference never decides. A trial that leaks
loses outright. **Do not overrule the verdict by reading transcripts** — fix the tasks and rerun.

## Phase 5 — iterate

ACCEPT B → B is next round's A; propose from what B still loses. KEEP A → if the rule never fired,
reword/re-place it once; if it fired and hurt, drop it under § Rejected with the scores. Stop at 3
rounds, two KEEP A in a row, or the budget.

## Phase 6 — land

1. Copy each agent's final accepted file into `.claude/agents/`; `git diff .claude/agents/` must equal
   the accepted proposals and nothing else.
2. Finish `retro.md`: per agent, rounds, score tables, accepted/rejected, total cost, open items.
3. Append the ledger row: sprint, date, from_sha, to_sha, version, PRs, tasks, accepted agents,
   rejected count, cost.
4. **Two PRs, two repos.**
   - Agent files → branch from `staging` in fairwins-platform, add files individually, PR titled
     `chore(retro): agent updates from sprint <W>` with the verdict table. `.claude/**` is inert to the e2e
     tiers, so it runs fast. The user reviews agent edits; merge only on their yes.
   - Suite, retro and ledger row → branch from `main` in chippr-tf-modules, PR titled
     `evals(fairwins): sprint <W> retro`. It holds gold answers; it never goes to the public repo.
5. **Refresh the private copies** once the agent PR merges: in chippr-tf-modules run
   `agent-kit/sync.sh fairwins <path to fairwins-platform clone>` and include the result in the evals PR (or a
   follow-up). `agent-kit/sync.sh --check fairwins` fails while the copies differ from `staging`.

## Phase 7 — the backlog, so the next sprint starts clean

1. Review every live item (`backlog list`): **DONE** (merged; cite the PR), **PARTIAL** (what
   remains), **DROP-CANDIDATE** (with reason), **KEEP** (does its priority fit next sprint?),
   **STALE CLAIM** (heartbeat > 24 h).
2. Apply what evidence settles: `backlog done <id> --pr N`; note PARTIALs. Drops, priority changes and
   other holders' stale claims are the user's call — list them.
3. `backlog prune --dry-run`, then `backlog prune`.
4. `$FAIRWINS_EVALS_DIR/suites/$W/retro.md` § Carry-over: counts by priority/area before and after, the P0/P1 list, blocked items
   and what they wait for, stale claims, and the decisions left to the user — this is
   `fairwins-sprint-plan`'s input.

## Output contract

```
VERDICT     per agent: ACCEPTED (round N) | NO CHANGE | NOT TESTED
EVIDENCE    score tables (wins A/B/tie, hard failures, cost) per agent
TASKS       new tasks by type and agent; regression tasks run
PROCESS     cadence/skill fixes proposed (from Phase 1 §7)
ACTIONS     files written; PR link
NEXT        unfixed failures, roster gaps, stale refs, carry-over decisions for the user
VERIFY      ran score.py — result: ACCEPT B | KEEP A, per agent
```

## Limits (say them in the retro)

A trial approximates a subagent: the agent body is the whole system prompt, its `tools:` and `model:`
apply, and the snapshot's CLAUDE.md loads. The main session's orchestration is only in `route` tasks.
Two reps is a small sample; a narrow win is KEEP A. Gold is what merged, and what merged can be wrong —
a later retro that overturns a gold fixes it, with a note in both.
