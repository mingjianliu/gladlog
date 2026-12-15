"""Plan or replay analysis-only historical reversions in a disposable checkout.

Use trusted, locally available Git revisions. Only --run executes Vitest.
Every reversal leaves the current tests and the real checkout untouched.
"""
import argparse
from collections import defaultdict
import csv
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory


PREFIX = "packages/analysis/"


def git(*args, data=None):
    return subprocess.check_output(["git", *args], input=data)


def candidates(impacts, evidence, root):
    """Prefer a small per-commit change with concrete, linked test assertions."""
    by_ticket = defaultdict(lambda: defaultdict(list))
    for row in evidence:
        ticket, sha, file = row["工单"], row["提交"], row["文件"]
        entry = impacts[ticket]
        if entry["state"] != "published" or row["旧版"] != "passed" or row["依据"] == "声明":
            continue
        if sha not in entry["landed"] or not re.fullmatch("[0-9a-f]{40}", sha):
            raise ValueError("Unlinked historical revision")
        if not file.startswith(PREFIX) or not file.endswith(".test.ts"):
            continue
        if ".." in Path(file).parts or not (root / file).is_file():
            continue
        by_ticket[ticket][sha].append([file, row["名称"], row["索引"]])
    return by_ticket


def prepare(impacts, rows, root, patches):
    groups = candidates(impacts, rows, root)
    commits = sorted({sha for group in groups.values() for sha in group})
    changed = defaultdict(list)
    diff = git("diff-tree", "--stdin", "-r", "--name-only", "-z",
               data="".join(h + "\n" for h in commits).encode())
    for path in diff.decode().split("\0"):
        if re.fullmatch("[a-f0-9]{40}", path):
            sha = path
        elif (path.startswith(PREFIX + "src/") and path.endswith(".ts")
              and ".test." not in path and "Generated" not in path):
            changed[sha].append(path)
    plan = {}
    for ticket, group in groups.items():
        if not re.fullmatch("T[0-9]+[a-z]?", ticket):
            raise ValueError("Invalid ticket identifier")
        for sha in sorted(group, key=lambda h: (len(changed[h]), -len(group[h]))):
            paths = changed[sha]
            if not 1 <= len(paths) <= 4:
                continue
            patch = git("diff", sha + "^", sha, "--", *paths)
            if not patch or len(patch) > 45000 or b"new file mode" in patch or b"deleted file mode" in patch:
                continue
            if apply_reverse(root, patch, dry=True):
                plan[ticket] = [sha, paths, group[sha], impacts[ticket]["impact"]]
                (patches / (ticket + ".patch")).write_bytes(patch)
                break
    return plan


def apply_reverse(root, patch, dry=False):
    args = ["git", "apply", "--no-index", "--reverse"]
    if dry:
        args.append("--check")
    result = subprocess.run(args, input=patch, cwd=root, capture_output=dry, check=not dry,
                            env={**os.environ, "GIT_CEILING_DIRECTORIES": str(root.parent)})
    return result.returncode == 0


def run(root, plan, added, output):
    # External dependencies may be shared, workspace imports must resolve to
    # the disposable sources rather than bypassing the historical change.
    deps = Path("node_modules").resolve()
    local = root / "node_modules"
    (local / "@gladlog").mkdir(parents=True)
    for dep in deps.iterdir():
        if not dep.name.startswith(".") and dep.name != "@gladlog":
            (local / dep.name).symlink_to(dep)
    for package in ("analysis", "parser", "parser-compat"):
        (local / "@gladlog" / package).symlink_to(root / "packages" / package)

    def execute(name, files):
        tests = sorted(p.removeprefix(PREFIX) for p in files)
        with (output / (name + ".log")).open("w") as log:
            result = subprocess.run(
                [deps / ".bin/vitest", "run", "--pool=vmThreads", "--maxWorkers=2",
                 "--minWorkers=1", "--reporter=json", "--outputFile=" + str(output / (name + ".json")), *tests],
                cwd=root / PREFIX, env={**os.environ, "GLADLOG_TEST_ISOLATE": "all"},
                stdout=log, stderr=log, timeout=600,
            )
        (output / (name + ".meta")).write_text(json.dumps([result.returncode, tests, str(root)]))
        if not (output / (name + ".json")).is_file() or (name.startswith("base-") and result.returncode):
            raise RuntimeError(f"Check {name}.log")

    suites = {ticket: set(added) | {row[0] for row in info[2]} for ticket, info in plan.items()}
    files = sorted(set().union(*suites.values()))
    for i in range(0, len(files), 24):
        execute("base-" + str(i), files[i:i+24])
    for ticket, suite in suites.items():
        before = {root / f: (root / f).read_bytes() for f in plan[ticket][1]}
        try:
            apply_reverse(root, (output / (ticket + ".patch")).read_bytes())
            if any(path.read_bytes() == old for path, old in before.items()):
                raise ValueError(f"Unchanged file on reversal {ticket}")
            execute(ticket, suite)
        finally:
            for path, old in before.items():
                path.write_bytes(old)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("impacts", "evidence", "output"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--base", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--run", action="store_true")
    args = parser.parse_args()
    base, target = (git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()
                    for ref in (args.base, args.target))
    out = args.output.resolve()
    out.mkdir(mode=0o700, parents=True, exist_ok=False)
    matrix = out / "matrix"
    matrix.mkdir()
    added = [p for p in git("diff", "--diff-filter=A", "--name-only", base, target,
                            "--", PREFIX + "test").decode().splitlines() if p.endswith(".test.ts")]
    if not added:
        raise ValueError("No added analysis tests")
    (out / "added.list").write_text("\n".join(added) + "\n")
    (out / "versions.json").write_text(json.dumps(dict(base=base, target=target)))
    with TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        with subprocess.Popen(["git", "archive", target, "package.json", "packages/analysis",
                               "packages/parser", "packages/parser-compat", "packages/desktop/test/fixtures"],
                              stdout=subprocess.PIPE) as archive:
            subprocess.run(["tar", "xf", "-"], stdin=archive.stdout, cwd=root, check=True)
            if archive.wait():
                raise RuntimeError("Incomplete Git archive")
        with args.evidence.open(encoding="utf-8-sig", newline="") as evidence:
            plan = prepare(json.loads(args.impacts.read_text()), csv.DictReader(evidence), root, matrix)
        (out / "candidates.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2))
        print(len(plan), "historical patches,", len(added), "added tests", flush=True)
        if args.run:
            run(root, plan, added, matrix)


if __name__ == "__main__":
    main()
