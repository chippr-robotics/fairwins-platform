# Shared backlog CLI

One `backlog.py` for every chippr-robotics project. A project's backlog is `backlog.yaml` (and `archive.yaml`) on
its own branch of this private repository: `tracker-fukuii`, `tracker-fairwins`. A claim is a compare-and-swap
`git push` to that branch, so it needs no PR and no CI. The CLI never touches your checkout and never force-pushes.
Standard library plus PyYAML; run it as `python3 -I backlog.py`.

The projects (repository each one's issue and PR numbers refer to, tracker branch, header text) are the `PROJECTS`
registry at the top of `backlog.py`. A new project is one entry plus a `tracker-<name>` branch.

## Usage

Commands and flags are the same for every project: `list show add claim heartbeat status release done drop prune
priority sprint note render check` (`backlog.py --help`, and the docstring at the top of the file).

```bash
export FUKUII_NODE=fukuii-fc                          # once per host: who you are
python3 -I backlog.py --project fukuii list
python3 -I backlog.py --project fukuii claim B-012 --agent forge --branch fix/x
python3 -I backlog.py --project fukuii status B-012 review --pr 1750
python3 -I backlog.py --project fukuii done B-012 --pr 1750

export FAIRWINS_NODE=fairwins-dev
python3 -I backlog.py --project fairwins add --title T --priority P2 --area contracts --sprint current
python3 -I backlog.py --project fairwins sprint B-012 2026-W49 --reason "committed at planning"
python3 -I backlog.py --project fairwins list --sprint current
```

`sprint` is optional on any item: an ISO week (`2026-W49`, or `current`). `render` prints the Markdown page to
stdout, or writes `index.md` and `burndown.svg` with `--out DIR`; it publishes nothing.

Exit codes: 0 done, 1 error (git, network, an invalid backlog, no project chosen), 2 usage, 3 refused (another
holder, not the holder, a forbidden transition).

## Choosing the project

`--project NAME`, else `BACKLOG_PROJECT`, else inferred from the git remotes of the clone (`--repo`, default `.`)
when exactly one project's product repository is among them. Otherwise it exits 1 and says how to choose.

## Environment

A flag beats the per-project variable, which beats the generic one where there is a generic one. The tracker remote
and branch are per project only: no generic form, so one shell setting cannot point another project at the wrong branch.

| Per project (`FUKUII_`, `FAIRWINS_`) | Generic | Meaning |
| --- | --- | --- |
| `<PROJECT>_NODE` | `BACKLOG_NODE` | who you are (`--by`) |
| `<PROJECT>_AGENT` | `BACKLOG_AGENT` | who works the item (`claim --agent`) |
| `<PROJECT>_TRACKER_REMOTE` | none | git remote for this repository (default `tracker`) |
| `<PROJECT>_TRACKER_BRANCH` | none | the branch (default `tracker-<project>`) |
| `<PROJECT>_BACKLOG_NOW` | `BACKLOG_NOW` | pin the clock (`YYYY-MM-DDTHH:MM:SSZ`; tests, reproducible renders) |

`BACKLOG_PROJECT` picks the project. Another project's per-project variables are ignored. A write refuses when
`BACKLOG_PROJECT` names a different project than the clone's git remotes do (pass `--project` to say which you mean).
A remote you did not name (`--remote` or the per-project variable) must point at `chippr-robotics/chippr-tf-modules`
for a write to go ahead; a read only warns. `check --file` and `render --file` need no project.

## From a product repository

The product clone needs a remote named `tracker` that points here (the CLI prints this command when it is missing):

```bash
git remote add tracker https://github.com/chippr-robotics/chippr-tf-modules.git
```

Then either run the script from a chippr-tf-modules clone, with `--repo /path/to/product-clone` (or from inside the
product clone, calling the script by its path), or vendor `backlog.py` into the product repository. A vendored copy
records where it came from, in a comment near its top or in the product's protocol file:

```
SOURCE: chippr-robotics/chippr-tf-modules ways-of-working/tools/backlog/backlog.py @ <SOURCE_SHA>
```

Update it by copying the file at a newer sha and changing that line. Do not edit a vendored copy; change it here.

## Migrating from a product repo's own tracker

Before the cutover a product clone used its own `origin` and a `tracker` branch in the product repository.

1. Unset any old `FUKUII_TRACKER_REMOTE` / `FUKUII_TRACKER_BRANCH` (`origin` / `tracker`). They would point the tool
   at the old branch.
2. Add the `tracker` remote (above), and set `FUKUII_NODE` or `FAIRWINS_NODE` as before.
3. The old in-repo branch is frozen at the cutover: nothing reads it afterwards, so do not write to it.

## Cross-project references

An item of another project is written `<project>:B-nnn` in `refs` or in notes: `fukuii:B-596`, `fairwins:B-001`.
They pass validation. A ref with a known project prefix must have a well-formed id (`fukuii:B-5` is an error). An
unknown prefix (`fukuil:B-596`, or a project this copy predates) is only a warning from `check`, so an older copy never
blocks writes after a project is added. Notes are free text and not checked. Other refs stay free text (`H4`, `#1654-B`, `tf-modules#21`). `depends_on` stays within
one backlog. Ids are numbered per project and never reused.

## Tests

```bash
python3 -I ways-of-working/tools/backlog/test_backlog.py -v
```

Offline: each case builds throwaway bare repositories. Every case runs once per project. (`python3 -I -m unittest
ways-of-working/tools/backlog/test_backlog.py` fails: `-I` drops the working directory from `sys.path`, and the
hyphens in `ways-of-working` cannot be imported otherwise. Without `-I` it works.)
