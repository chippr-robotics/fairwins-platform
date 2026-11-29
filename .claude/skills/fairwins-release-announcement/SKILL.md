---
name: fairwins-release-announcement
description: After a FairWins sprint's release is cut, draft what tells people about it — release notes for members and institutional readers, a feature announcement under docs/blog/features when a member-facing capability shipped, and the social kit (X, LinkedIn, 16:9 banner image prompt). Every claim is verified at the tag. Use when a vX.Y.Z release is published, when asked to "announce" a release or write release notes, or when a release went out unannounced. Drafting is read-only research plus local files; publishing or posting anything is outward-facing and never done without explicit approval of the exact text.
---

# Release announcement

Usually run by `crier` (`.claude/agents/crier.md`); its rules (verified at the tag, no unsupported
assurance, honest fees, public repo / private backend, approval before anything leaves) apply here.

## Inputs

- `TAG` — the release (e.g. `v1.22.0`), and `W` — the sprint it closed.
- `BASE` — the last release people already heard about. Usually the previous tag; if several releases
  went out unannounced, ask, and say in the notes what range they cover.

## 1. Gather facts (🟢 read-only)

```bash
git fetch origin --tags
gh release view $TAG -R chippr-robotics/fairwins-platform          # the generated notes + assets
git log --first-parent --format='%h %ad %s' --date=short $BASE..$TAG \
  | grep -v -E 'chore\(release\)|\[skip release\]|release/.*-changelog|backmerge'
```

Also read: `CHANGELOG.md` for the range; the spec of each candidate headline (`specs/NNN-*/spec.md`);
and the **code and config at the tag** for each headline — `git show $TAG:<path>`. Check, per headline:
is the feature flag on in `tenants/fairwins/manifest.json`? is the contract deployed on the chains you
are about to name (`deployments/`)? is the gateway module enabled in the deployment config? A flag that
is off, a tenant-gated feature, or an undeployed chain makes it **groundwork** or **limited
availability**, never "live".

Sort into three buckets; drop `test`, `ci`, `build`, `docs` and `spec` items unless a member or an
institution would notice:
1. **Available today** — new surfaces, flows, networks, controls.
2. **Safer and more correct** — fixes, hardening, honest-state improvements (a read that no longer
   shows a zero, a fee now disclosed).
3. **Groundwork** — merged but not switched on; say what it will make possible, not that it works.

## 2. Release notes (the default deliverable)

`docs/blog/posts/releases/$TAG.md` — short, scannable, two audiences in one page:

```
# FairWins vX.Y.Z — <sprint W theme>
<one line: the range and the shape of the release>

## For members            what's new and where to find it (nav path), what it costs (fee line or "no fee")
## For institutions       controls, custody and compliance changes; what an operator must do, if anything
## Fixed                  member-visible fixes only
## Groundwork             what is merged but not yet on
```

Link each headline to its feature post or spec, never to a private repo or tracker item.

## 3. Feature announcement (when a capability shipped)

Follow `docs/blog/features/README.md` exactly: next `NN-<slug>/` directory, `blog.md` (benefit
first, the exact flow — what the member sees before they sign — fees, risks, availability) and
`social.md` (X post, LinkedIn post, 16:9 banner image prompt), plus the Index row with Status
`Draft`. Leave `<link>` placeholders for the live URL.

## 4. Check before showing anyone

- [ ] Every headline cites a PR/commit in the range and the code at the tag.
- [ ] No claim that our contracts are audited; third-party audits named as theirs.
- [ ] Every fee stated with its source and cap, or "no fee"; nothing called free that is not.
- [ ] Nothing about the private backend, its components, hosts or vendors; no undisclosed security issue.
- [ ] Availability per chain matches `deployments/`; tenant-gated features say so.
- [ ] X post ≤ 280 characters.

## 5. Approval and hand-off

Show the maintainer the exact files. Nothing is published, posted or scheduled without an explicit
yes to that text. After approval, commit the drafts on a branch, open a PR to `staging`
(`docs(blog): announce $TAG`), and hand publishing to the chippr-bots blog pipeline — crier does not
run it. When published, flip the feature post's Index Status to `Published`.

## Report

Files written; the range; for each headline its evidence; claims downgraded and why; what waits on
approval.
