#!/usr/bin/env python3
"""List the PRs of a sprint, route each to the agents that own its area, and
trace fix PRs back to the sprint PR whose lines they changed.

Usage (from the repo root):
  python3 -I .claude/skills/fairwins-sprint-retro/scripts/sprint_prs.py \
      [--from REF] [--to REF] [--json] [--no-lineage]

A sprint is one week of work on `staging`, ending in a staging->main promotion.
--from defaults to the `to_sha` of the last row of the eval ledger, which lives
in the PRIVATE repo (chippr-robotics/chippr-tf-modules, evals/fairwins/ledger.tsv):
--ledger PATH, else $FAIRWINS_EVALS_DIR/ledger.tsv, else the sibling clone
../chippr-tf-modules/evals/fairwins/ledger.tsv.
With no ledger row (the FIRST retro) --from is required: pass the previous
promotion's merge base, e.g. `git merge-base origin/main origin/staging` taken
before this sprint's promotion. --to defaults to origin/staging.

PRs reach staging either squashed (`type(scope): subject (#N)`) or as merge
commits (`Merge pull request #N from ...`, the PR title on the body's first
line). The walk is --first-parent, so each PR is one row either way. Release
paperwork and back-merges (`[skip release]`, `release/*-changelog`, a merge of
`main`) are skipped: they carry no sprint work.
"""
import argparse, json, os, re, subprocess, sys
from collections import Counter

# Path prefix -> owning agent. FIRST match wins, so the specific prefixes sit above
# the general ones. Source: .claude/agents/README.md (Roster, Routing).
ROUTES = [
    # release train (conductor) before mark's general .github/workflows
    (".github/workflows/release.yml", "conductor"), ("scripts/release/", "conductor"),
    ("CHANGELOG", "conductor"), ("docs/runbooks/release-and-promotion.md", "conductor"),
    ("version.json", "conductor"), ("version-explain.txt", "conductor"), ("artifacts.md", "conductor"),
    ("native-digests/", "conductor"),
    ("marketing/", "crier"), ("docs/blog/", "crier"),
    # contracts: specialists first, keel is the default owner
    ("contracts/oracles/", "augur"),
    ("contracts/custody/", "custos"), ("contracts/access/SanctionsGuard", "custos"),
    ("contracts/apps/", "custos"),
    ("contracts/account/", "latch"), ("contracts/privacy/", "latch"),
    ("contracts/fees/", "teller"),
    ("contracts/mocks/", None),
    ("contracts/", "keel"),
    # frontend seams
    ("frontend/src/lib/custody/", "custos"), ("frontend/src/lib/screening/", "custos"),
    ("frontend/src/lib/chains/writeRail.js", "custos"),
    ("frontend/src/lib/passkey/", "latch"), ("frontend/src/lib/hardware/", "latch"),
    ("frontend/src/lib/recovery/", "latch"), ("frontend/src/lib/backup/", "latch"),
    ("frontend/src/lib/applock/", "latch"), ("frontend/src/lib/verify/", "latch"),
    ("frontend/src/lib/bitcoin/", "satchel"), ("frontend/src/lib/solana/", "satchel"),
    ("frontend/src/lib/chains/", "satchel"), ("frontend/src/lib/portfolio/", "satchel"),
    ("frontend/src/config/networks.js", "satchel"), ("frontend/src/config/bitcoinNetworks.js", "satchel"),
    ("frontend/src/config/solanaNetworks.js", "satchel"),
    ("frontend/src/", "glass"), ("frontend/miniapps/", "glass"), ("frontend/cypress/", "glass"),
    # services and packages
    ("services/sigil-bridge/", "latch"),
    ("services/finops-exporter/", "teller"),
    ("services/relay-gateway/", "relay"), ("services/oz-relayer/", "relay"),
    ("services/alto-bundler/", "relay"), ("services/mcp-server/", "relay"),
    ("packages/finops-catalogue/", "teller"),
    ("packages/intent-types/", "relay"), ("packages/assistant-contract/", "relay"), ("packages/abi/", "relay"),
    ("subgraph/", "relay"),
    ("scripts/finops/", "teller"), ("infra/grafana/", "teller"),
    # the deploy path
    ("tenants/", "mark"), ("deployments/", "mark"), ("scripts/deploy/", "mark"), ("scripts/secrets/", "mark"),
    ("scripts/native/", "mark"), ("infra/", "mark"), (".github/workflows/", "mark"), (".github/actions/", "mark"),
    ("package-lock.json", "mark"), ("Dockerfile", "mark"), ("cloudbuild", "mark"), ("ops/", "mark"),
    ("turbo.json", "mark"), ("tools/", "mark"),
]

# A change under these paths can escrow, pay out, refund, charge, or decide who may.
MONEY = ("contracts/wagers/", "contracts/pools/", "contracts/staking/", "contracts/liquidity/", "contracts/bridge/",
         "contracts/clearpath/", "contracts/tokens/", "contracts/fees/", "contracts/upgradeable/",
         "contracts/access/MembershipManager", "contracts/custody/", "contracts/account/", "contracts/oracles/",
         "contracts/naming/", "services/relay-gateway/src/x402/", "services/relay-gateway/src/fees/")

CODE_EXT = (".sol", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".py", ".sh")
LINEAGE_ROOTS = ("contracts/", "frontend/src/", "frontend/miniapps/", "services/", "packages/", "scripts/")
SKIP = re.compile(r"\[skip release\]|release/[^ ]*-changelog|Merge branch 'main'|Merge remote-tracking branch "
                  r"'origin/main'|^chore\(release\)", re.I)
BACKMERGE = re.compile(r"Merge pull request #\d+ from \S+/(main|back-?merge\S*)$|^chore[^:]*: back-?merge (of )?main",
                       re.I)


def git(*a, check=True):
    r = subprocess.run(["git", *a], capture_output=True, text=True)
    if check and r.returncode:
        sys.exit(f"git {' '.join(a)}: {r.stderr.strip()}")
    return r.stdout


def ledger_path(explicit=None):
    if explicit:
        return explicit
    d = os.environ.get("FAIRWINS_EVALS_DIR") or os.path.join("..", "chippr-tf-modules", "evals", "fairwins")
    return os.path.join(d, "ledger.tsv")


def default_from(led):
    if os.path.exists(led):
        rows = [l.rstrip("\n").split("\t") for l in open(led) if l.strip() and not l.startswith("#")]
        if rows and len(rows[-1]) > 3 and rows[-1][3]:
            return rows[-1][3]  # to_sha
    sys.exit("no ledger row yet: the FIRST retro needs an explicit --from (the previous promotion's merge base, "
             "e.g. the staging commit main was promoted from last week)")


def is_test(f):
    b = os.path.basename(f)
    return (f.startswith(("test/", "frontend/cypress/e2e/")) or "/__tests__/" in f or "/test/" in f
            or re.search(r"\.(test|spec)\.[cm]?[jt]sx?$", b) is not None)


def owner(f):
    for pre, ag in ROUTES:
        if f.startswith(pre):
            return ag
    return None


def route(files):
    agents = {a for a in (owner(f) for f in files) if a}
    code = [f for f in files if f.endswith(CODE_EXT)]
    if code:
        agents.add("witness")  # "Then always witness" (.claude/agents/README.md)
    money = any(f.startswith(MONEY) and not is_test(f) for f in files)
    return sorted(agents), money


COMMENT = re.compile(r"^\s*(//|/\*|\*|#|$)")


def lineage(sha, parent, in_range):
    """Sprint PRs whose non-test source lines this commit deletes or rewrites.

    Blame runs with -w -M -C, so a line an earlier commit only re-indented,
    moved or copied is credited to the commit that wrote it; comment and blank
    lines are skipped, so a TODO a later PR fulfils does not count. Even so, a
    pair is a candidate, not a defect: read both PRs.
    """
    origins = Counter()
    diff = git("diff", "-U0", parent, sha, "--", *LINEAGE_ROOTS)
    cur, old_ln = None, 0
    targets = {}
    for line in diff.splitlines():
        if line.startswith("--- "):
            cur = line[6:] if line.startswith("--- a/") else None
            if cur and (is_test(cur) or not cur.endswith(CODE_EXT)):
                cur = None
        elif line.startswith("+++ "):
            continue
        elif line.startswith("@@"):
            old_ln = int(re.match(r"@@ -(\d+)", line).group(1))
        elif line.startswith("-") and cur:
            if not COMMENT.match(line[1:]):
                targets.setdefault(cur, []).append(old_ln)
            old_ln += 1
    for f, lines in targets.items():
        for ln in lines:
            out = git("blame", "-w", "-M", "-C", "--porcelain", "-L", f"{ln},{ln}", parent, "--", f, check=False)
            b = re.match(r"^([0-9a-f]{40}) ", out)
            if b and b.group(1) in in_range:
                origins[in_range[b.group(1)]] += 1
    return dict(origins)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="frm")
    ap.add_argument("--to", default="origin/staging")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--no-lineage", action="store_true")
    ap.add_argument("--ledger", help="eval ledger (default: $FAIRWINS_EVALS_DIR/ledger.tsv)")
    a = ap.parse_args()
    frm = a.frm or default_from(ledger_path(a.ledger))
    log = git("log", "--first-parent", "--reverse", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", f"{frm}..{a.to}")
    rows, in_range, skipped = [], {}, 0
    for rec in log.split("\x1e"):
        if not rec.strip():
            continue
        sha, parents, subj, body = rec.strip("\n").split("\x1f")
        parents = parents.split()
        first = body.strip().split("\n", 1)[0]
        if SKIP.search(subj) or SKIP.search(first) or BACKMERGE.search(subj) or BACKMERGE.search(first):
            skipped += 1
            continue
        m = re.search(r"\(#(\d+)\)\s*$", subj) or re.search(r"Merge pull request #(\d+)", subj)
        pr = int(m.group(1)) if m else None
        title = subj
        if subj.startswith("Merge pull request") and body.strip():
            title = body.strip().split("\n", 1)[0]  # the PR title GitHub writes into a merge commit
        kind = (re.match(r"(\w+)(\(|!|:)", title) or [None, "other"])[1]
        parent = parents[0]
        stat = git("diff", "--numstat", parent, sha)
        files, ins, dels = [], 0, 0
        for l in stat.splitlines():
            i, d, f = l.split("\t", 2)
            files.append(f)
            ins += int(i) if i.isdigit() else 0
            dels += int(d) if d.isdigit() else 0
        agents, money = route(files)
        text = title + "\n" + body
        rows.append(dict(pr=pr, sha=sha, parent=parent, kind=kind, subject=title,
                         specs=sorted(set(re.findall(r"\bspecs?/(\d{3})-", "\n".join(files)))
                                      | set(re.findall(r"\bspec (\d{3})\b", text, re.I))),
                         backlog=sorted(set(re.findall(r"\bB-\d+\b", text))),
                         files=len(files), ins=ins, dels=dels, tests=sum(1 for f in files if is_test(f)),
                         agents=agents, money=money, fixes_lines_of={}))
        key = pr or sha[:9]
        in_range[sha] = key
        if len(parents) > 1:  # a merged PR: blame credits its branch commits, not the merge
            for c in git("rev-list", f"{parent}..{sha}").split():
                in_range[c] = key
    if not a.no_lineage:
        for r in rows:
            if r["kind"] == "fix":
                r["fixes_lines_of"] = {k: v for k, v in lineage(r["sha"], r["parent"], in_range).items()
                                       if k != (r["pr"] or r["sha"][:9])}
    if a.json:
        json.dump(dict(frm=git("rev-parse", frm).strip(), to=git("rev-parse", a.to).strip(), skipped=skipped,
                       prs=rows), sys.stdout, indent=1)
        return
    print(f"# sprint {frm[:9]}..{a.to}  ({len(rows)} PRs, {skipped} release/back-merge commits skipped)")
    print("pr\tkind\tmoney\tagents\tfiles\t+/-\ttests\tfixes_lines_of\tsubject")
    for r in rows:
        fx = ",".join(f"#{k}:{v}" for k, v in r["fixes_lines_of"].items())
        print(f"{r['pr']}\t{r['kind']}\t{'$' if r['money'] else '-'}\t{','.join(r['agents']) or '-'}\t{r['files']}\t"
              f"+{r['ins']}/-{r['dels']}\t{r['tests']}\t{fx or '-'}\t{r['subject'][:100]}")
    roster = Counter(x for r in rows for x in r["agents"])
    unrouted = sum(1 for r in rows if not set(r["agents"]) - {"witness"} and r["kind"] in ("feat", "fix"))
    print(f"\n# agent load: {dict(roster.most_common())}")
    print(f"# money-path PRs: {sum(r['money'] for r in rows)}")
    print(f"# feat/fix PRs with no specialist owner (roster-gap signal): {unrouted}")


if __name__ == "__main__":
    main()
