#!/usr/bin/env python3
"""Find stale references in the agent files: backticked repo paths that no
longer exist, `npm run` scripts no package.json defines, and agents they hand
off to that do not exist. Mechanical input to the retro's proposals.

  python3 -I .claude/skills/fairwins-sprint-retro/scripts/agent_lint.py [.claude/agents/*.md]
"""
import glob, json, os, re, subprocess, sys

files = sys.argv[1:] or sorted(glob.glob(".claude/agents/*.md"))
tracked = subprocess.run(["git", "ls-files"], capture_output=True, text=True).stdout.split()
tracked_set = set(tracked)
agents = {os.path.basename(f)[:-3] for f in glob.glob(".claude/agents/*.md")} - {"README", "REFERENCES"}

# npm scripts: root package.json plus every workspace (and any tracked package.json outside node_modules)
scripts, ws_scripts = set(), {}
for pj in [p for p in tracked if p.endswith("package.json") and "node_modules/" not in p]:
    try:
        data = json.load(open(pj))
    except Exception:
        continue
    names = set((data.get("scripts") or {}).keys())
    scripts |= names
    ws_scripts[os.path.dirname(pj) or "."] = names
    if data.get("name"):
        ws_scripts[data["name"]] = names

TOP = ("contracts", "frontend", "services", "packages", "scripts", "docs", "specs", "infra", "tenants",
       "deployments", "test", "subgraph", r"\.github", r"\.claude", r"\.specify")
PATH = re.compile(r"`((?:" + "|".join(TOP) + r")/[\w./*{}@<>-]+)`")
NPM = re.compile(r"\bnpm\s+run(?:\s+-s)?(?:\s+(?:-w|--workspace)[ =]([\w@/.-]+))?\s+([\w:.-]+)")
HANDOFF = re.compile(r"`(\w+)`\s+(?:agent|for\b)|\b(?:delegate|hand(?:s)? (?:it )?off|defer|route)s?\s+(?:it\s+)?"
                     r"(?:to\s+)?`(\w+)`|→\s*`(\w+)`", re.I)
# Agent names a FairWins file might plausibly mean; a backticked word outside this set is code, not an agent.
KNOWN = {"keel", "augur", "custos", "latch", "relay", "teller", "mark", "satchel", "glass", "witness",
         "conductor", "crier", "marshal", "forge", "eye", "prism", "herald"}
# gitignored, per-machine trees: their absence in a clone is not staleness
LOCAL_ONLY = (".claude/evals/runs", ".claude/worktrees", ".local")
bad = 0
for f in files:
    if os.path.basename(f) in ("README.md", "REFERENCES.md"):
        continue
    text = open(f).read()
    issues = []
    for p in sorted(set(PATH.findall(text))):
        if any(c in p for c in "*{}<>") or p.startswith(LOCAL_ONLY):
            continue
        q = p.rstrip("/.").split("#")[0]
        q = re.sub(r":\d+(-\d+)?$", "", q)  # path:line
        if not os.path.exists(q) and q not in tracked_set and not any(t.startswith(q + "/") for t in tracked):
            issues.append(f"missing path  {p}")
    for ws, name in sorted(set(NPM.findall(text))):
        pool = ws_scripts.get(ws.rstrip("/"), set()) if ws else scripts
        if name not in pool and not name.startswith("<"):
            issues.append(f"npm script?   {('-w ' + ws + ' ') if ws else ''}{name}")
    for m in HANDOFF.finditer(text):
        a = next(g for g in m.groups() if g).lower()
        if a in KNOWN and a not in agents:
            issues.append(f"unknown agent {a}")
    if issues:
        bad += len(issues)
        print(f"## {f}")
        for i in sorted(set(issues)):
            print(f"  - {i}")
print(f"\n{bad} possible stale reference(s) in {len(files)} file(s)")
