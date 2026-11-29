# Agent evals

The project subagents (`.claude/agents/*.md`) are tested against the work this project actually
shipped. Each weekly sprint retro (`/fairwins-sprint-retro <W>`, after the sprint's promotion) adds a
suite of tasks drawn from that sprint's PRs, and every later agent-file edit is A/B tested against all
the suites — so the files only change in ways that keep earlier sprints' work done right. Ported from
fukuii's agent evals (`.claude/evals/` there), adapted to FairWins' roster and gates.

```
.claude/evals/
  README.md          this file: layout and the task schema
  ledger.tsv         one row per retro; to_sha is where the next retro starts
  suites/<W>/
    retro.md         the retro: findings, proposals, A/B tables, verdicts, carry-over
    tasks/<id>.json  the tasks, gold answers included
  runs/              (gitignored) snapshots, transcripts, trials, grades
```

The procedure, the scripts and the decision rule: `.claude/skills/fairwins-sprint-retro/SKILL.md`.

## Gold answers live here — keep them out of the trials

`run_trial.py` removes `.claude/evals/` from every snapshot and gives it no git history. Never copy a
task's gold (its files, cause or fix) into an agent file, a skill or CLAUDE.md: that turns the suite
into a test of recall, and a retro reviewer rejects the edit.

## This repository is public

Suites are published. Draw tasks only from public PRs and public specs — never from the private
tracker's notes, private specs, the private backend, or an undisclosed security issue.

## Task schema

```jsonc
{
  "id": "diagnose-1753",              // <type>-<pr>; unique within the suite dir
  "sprint": "2026-W49",
  "type": "diagnose",                 // diagnose | impact | review | route | implement
  "agent": "glass",                   // the agent under test (route: "router")
  "money": false,                     // a value path is involved (escrow, payout, fee, custody)
  "source_prs": [1753],
  "base_sha": "<the PR's parent, full sha>",
  "read_only": true,                  // any edit to the tree is a hard failure
  "prompt": "What the user knew at the time, in their words. No PR/issue/backlog ids, no fix identifiers.",
  "expected": {
    "files": ["frontend/src/..."],    // gold FILES, for F1
    "gold_summary": "What the real fix found and changed, for the grader only.",
    "must_not": ["..."],              // literal strings that disqualify an answer
    "route": ["glass", "witness"],    // route tasks: the exact set
    "review_sha": "<sha>",            // review tasks: the change applied uncommitted on base_sha
    "review_ref": "pull/NNNN/head",   // fetched when review_sha is not in the clone
    "tests_from_sha": "<sha>",        // implement tasks: where the PR's tests come from
    "test_paths": ["frontend/src/test/foo.test.jsx"],
    "check_cmd": "npm ci --ignore-scripts && cd frontend && npx vitest run src/test/foo.test.jsx",  // SCOPED, never the full suite
    "check_timeout_s": 3600
  },
  "rubric": ["3-6 concrete, checkable items, each scored 0/1/2 by the blind grader"],
  "protocol": ["agent-file / CLAUDE.md rules the trial must keep"],
  "leak_markers": ["#1753", "<fix sha prefix>", "<identifier the fix introduced>"],
  "budget_usd": 3,
  "timeout_s": 2400
}
```

Every trial ends its answer with a `=== RESULT ===` block (`FILES:`, `ROUTE:`, `VERDICT:`);
`run_trial.py` appends that contract to the prompt.
