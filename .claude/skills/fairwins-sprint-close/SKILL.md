---
name: fairwins-sprint-close
description: Close a FairWins weekly sprint through the release train — freeze staging, predict the version, open and (with the user's go-ahead) merge the staging→main promotion, follow release.yml to its tag and release, merge the release record PR safely, complete the main→staging back-merge, close out the sprint in the backlog, and hand off to the announcement and the retro. Use at the end of each sprint, when asked to "promote", "cut the release", "close the sprint" or "ship this week's work", or when a promotion/release/back-merge is stuck. Run by the conductor agent; every one-way door waits for an explicit yes.
---

# Sprint close: the release train

Usually run by `conductor` (`.claude/agents/conductor.md`). The procedure of record is
`docs/runbooks/release-and-promotion.md`; this skill is the weekly path through it. Backlog CLI:
`.claude/skills/fairwins-backlog/SKILL.md` (alias `backlog`).

Gates: 🟢 read-only, run freely · 🟡 reversible write (a PR, a backlog edit) · 🔴 one-way door —
**state the exact action, the version it mints and the evidence, then wait for the user's explicit
yes.** Standing permission to merge green *feature* PRs does not cover any 🔴 step.

## 0. Preconditions (🟢)

```bash
git fetch origin main staging --tags
git log --oneline origin/staging..origin/main     # must print NOTHING (back-merge complete)
gh issue list -R chippr-robotics/fairwins-platform --label release-drift --state open
gh pr list -R chippr-robotics/fairwins-platform --base staging --head chore/auto-backmerge-main-into-staging
gh run list -R chippr-robotics/fairwins-platform --branch staging --limit 5   # staging green?
```

If `main` holds commits `staging` lacks, finish the back-merge first (§6) — a promotion over drift
either conflicts or ships a stale record.

## 1. Freeze (🟡)

- **Freeze SHA** = `git rev-parse origin/staging` at freeze time (default Friday 18:00 UTC). Write it
  down; everything after is the next sprint.
- PRs still open against `staging` stay open and ride the next sprint; their backlog items move with
  `backlog sprint <id> <next W> --reason "missed freeze"`.
- Check what the freeze contains: `git log --first-parent --oneline origin/main..<freeze SHA>`.
- **Every feat/fix PR in the freeze had a review before it merged**: a `witness` pass in the PR
  body (its commands and results) or a review on the PR
  (`gh pr view N --json reviews,comments`). List the PRs that had neither, in the promotion body,
  so the promotion review knows they are first reads. In 2026-W47 and W48, six defects across three
  PRs (#1699's gap, #1721, #1738) were first seen by the promotion review, one sprint late.

## 2. Predict the version (🟢)

The release is computed on `main` from every commit subject since the last tag. Predict it now:

```bash
# version.js reads the tags and the subjects since the highest one AT HEAD, so run it at the freeze SHA
git worktree add --detach /tmp/fw-freeze <freeze SHA>
(cd /tmp/fw-freeze && node scripts/release/version.js --explain)   # next version + each subject's class
git worktree remove /tmp/fw-freeze
```

The bump is the most significant class in the range (one `feat` among fifty `chore`s is a minor);
`[skip release]` commits do not vote; an empty range releases nothing. The promotion's own merge
subject (`Merge pull request #N from chippr-robotics/staging`) fails to classify and votes for nothing.
Say the predicted `vX.Y.Z` and the subjects that decide it. A surprise is a stop.

## 3. Open the promotion PR (🟡)

```bash
gh pr create -R chippr-robotics/fairwins-platform --base main --head staging \
  --title "chore: promote staging to production — vX.Y.Z (<sprint W>: <one-line theme>)" \
  --body "<freeze SHA, predicted version and why, the PRs in the range, backlog ids done>"
```

The head is `staging` itself, so the PR moves if `staging` moves: if work merged after the freeze,
say so in the body or wait for the next sprint. Wait for every check, including **staging must mirror
production** (`scripts/release/check-promotion-config.js`) — a config difference it does not enumerate
is a real stop, not a flake. One re-run of a red job, then name the cause (conductor rule 4).

## 4. Merge the promotion (🔴)

Ask: "Merge promotion #N into main with a MERGE COMMIT? It mints vX.Y.Z (<reason>) and deploys
production." On a yes:

```bash
gh pr merge <N> -R chippr-robotics/fairwins-platform --merge     # never --squash, never --admin
```

## 5. Follow the release (🟢 → 🔴)

```bash
gh run list -R chippr-robotics/fairwins-platform --workflow release.yml --branch main --limit 3
gh run watch <id> -R chippr-robotics/fairwins-platform
gh release view vX.Y.Z -R chippr-robotics/fairwins-platform
```

- Native jobs (Android/iOS build + smoke) gate the `release` job; a native failure is `mark`'s to
  diagnose — and the release mints nothing until it passes (v1.16.0).
- The record PR `release/vX.Y.Z-changelog` → `main` is opened by GITHUB_TOKEN and **gets no check
  runs** until closed and reopened by hand (🟡: `gh pr close N && gh pr reopen N`).
- **Merging the record PR is 🔴.** First prove the merge subject will not mint a version:
  `node scripts/release/classify.js --title "Merge pull request #<N> from chippr-robotics/release/vX.Y.Z-changelog"`
  must FAIL. Then ask, and merge with GitHub's **default** message (`gh pr merge N --merge` with no
  `--subject`). Never retitle it. If a subject must be set, put `[skip release]` in the body.
- A version minted by mistake cannot be withdrawn (tags are immutable): merge its record PR anyway and
  report it.

## 6. Back-merge `main` → `staging` (🟡, merge commit)

`branch-policy.yml` opens `chore/auto-backmerge-main-into-staging` → `staging` when `main` is ahead.
Approve its held workflow runs, wait for green, merge **with a merge commit** (it is a staging PR, so
standing merge permission applies once green). Then verify:

```bash
git fetch origin main staging && git log --oneline origin/staging..origin/main   # must print NOTHING
```

## 7. Close out the sprint (🟡)

```bash
backlog list --sprint <W>                     # every committed item
backlog done <id> --pr <N>                    # each item whose PR is in the freeze (cite it)
backlog sprint <id> <next W> --reason "carried: <what remains>"   # unfinished, still wanted
```

Read back every issue a merged PR said `Closes #N` for; `close-linked-issues.yml` closes on the staging
merge, and a missed close is reported, not assumed. Drops and priority changes are the user's call.

## 8. Hand off

- `crier` → `fairwins-release-announcement` for vX.Y.Z (drafts only).
- Main session → `fairwins-sprint-retro <W>` over `<last ledger to_sha>..<freeze SHA>`.

## Report

```
SPRINT     <W>, freeze <sha>, promotion #N (merged <sha>), version vX.Y.Z (predicted = minted?)
RELEASE    run <url>, release <url>, record PR #N, back-merge #N, staging..main empty: yes/no
BACKLOG    done n / committed m; carried: ids; dropped: none unless the user said so
WAITING    every 🔴 step not yet approved
VERIFY     ran <command> — result: PASS | FAIL | DID NOT RUN
```
