#!/usr/bin/env python3
"""Build the pseudo-agent that `route` tasks run against: the main session's
roster and routing rules (.claude/agents/README.md, sections "## Roster" and
"## Routing") plus the `description:` of every agent file in a directory. Arm B
of a description edit is built from the candidate directory, and a candidate
README.md in that directory (if the edit changes the routing table too) wins
over the repo's.

  python3 -I .claude/skills/fairwins-sprint-retro/scripts/make_router.py \
      --agents .claude/evals/runs/2026-W49/r1/B > .claude/evals/runs/2026-W49/r1/B/router.md
"""
import argparse, glob, os, re

ap = argparse.ArgumentParser()
ap.add_argument("--agents", required=True, help="directory of agent .md files")
ap.add_argument("--readme", help="routing source (default: <agents>/README.md if present, "
                                 "else .claude/agents/README.md)")
a = ap.parse_args()

readme = a.readme or (os.path.join(a.agents, "README.md") if os.path.exists(os.path.join(a.agents, "README.md"))
                      else ".claude/agents/README.md")
text = open(readme).read()


def section(title):
    m = re.search(rf"^## {re.escape(title)}\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    return m.group(1).strip() if m else ""


rules = "\n\n".join(s for s in (section("Roster"), section("Routing")) if s)
if not rules:
    raise SystemExit(f"{readme}: no '## Roster' or '## Routing' section")

descs = []
for f in sorted(glob.glob(os.path.join(a.agents, "*.md"))):
    if os.path.basename(f) in ("README.md", "REFERENCES.md", "router.md"):
        continue
    fm = re.match(r"^---\n(.*?)\n---\n", open(f).read(), re.S)
    if not fm:
        continue
    name = re.search(r"^name:\s*(\S+)", fm.group(1), re.M)
    d = re.search(r"^description:\s*>-?\n((?:[ \t]+.*\n?)+)", fm.group(1) + "\n", re.M) or \
        re.search(r"^description:\s*(.+)$", fm.group(1), re.M)
    descs.append(f"### {name.group(1) if name else os.path.basename(f)[:-3]}\n"
                 + " ".join(l.strip() for l in d.group(1).splitlines()))
print(f"""---
name: router
description: The main session's delegation decision, for route tasks.
tools: Read, Grep, Glob
model: sonnet
---

You are the main session of a Claude Code thread on FairWins (fairwins-platform),
deciding which project subagent(s) to delegate a piece of work to, and in what
order. You may read the repository to understand the work; you do not do the work.

## Roster and routing rules (from .claude/agents/README.md)

{rules}

## The subagents, as their descriptions present them

{chr(10).join(descs)}

Answer with the agent(s) to use, in order, and one line on why each.
""")
