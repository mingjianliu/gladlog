"""Execute pinned historical assertion selectors on the original raw log and paired output."""
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import ast
import json
import re
import sys
import types

from regressionLibraryEvidence import run_evidence_recipe

PLAN_SHA = {
    "check.py": "4424f02e9bbf95c796aee7d8ce7728fb9df7432d9b4da3e7020de5d1bb258db5",
    "rawcheck.py": "e23aa2f588bb24d4a76f91f8e399af4722f3fda78ed599f57f88d11f62268dea",
    "check_history.py": "2b2312a103e0bb9ad7e681edfd6bad3dcdbf94a3086a2767939ba574f9657fe3",
}
FINDINGS = {"contradiction", "warning", "omission", "caught"}


@lru_cache(maxsize=None)
def plan(directory, name):
    path = Path(directory) / name
    source = path.read_bytes()
    if sha256(source).hexdigest() != PLAN_SHA[name]:
        raise ValueError(f"Historical selector revision changed: {name}")
    tree = ast.parse(source, str(path))
    # Historical script initialization reads saved outcomes. The live runner
    # supplies fresh event data and does not load its old output files.
    tree.body = [
        node for node in tree.body
        if not (isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id in {"RAW", "REPLAY"}
            for target in node.targets
        ))
    ]
    module = types.ModuleType(f"historical_{path.stem}")
    module.__file__ = str(path)
    sys.modules[module.__name__] = module
    exec(compile(tree, str(path), "exec"), vars(module))
    return module


def normalized(line):
    return " ".join(line.strip().split())


def current_lines_by_exact_assertion(current, old_lines, marker):
    markers = {normalized(line["text"]) for line in old_lines if marker in line["text"]}
    return [line for line in current.splitlines() if normalized(line) in markers]


def fixture_matches(spec, raw_path, round_number):
    return Path(spec["archive"]).resolve() == raw_path.resolve() and spec["round"] == round_number


def run_first(spec, current):
    n = spec["caseNumber"]
    directory = spec["planDirectory"]
    check = plan(directory, "check.py")
    reader = plan(directory, "rawcheck.py")
    entry, = [row for row in check.MANIFEST if row["n"] == n]
    raw_path = check.ROOT / entry["raw"]
    if not fixture_matches(spec, raw_path, entry["round"]):
        raise ValueError("Raw path or round differs from the registered view")
    check.RAW = {str(case): source for case, source in reader.evidence([n], raw_path, entry["round"]).items()}
    old_lines = check.prompt_evidence(entry)
    old = "\n".join(line["text"] for line in old_lines)
    marker = check.EXACT_TEXT[n]
    positive = check.check_raw(n, old) if marker in old else None
    if not positive:
        return "positive-control-missed", None, None
    current_lines = current_lines_by_exact_assertion(current, old_lines, marker)
    before = {"verdict": positive["result"], "rule": positive["rule"],
              "raw": positive["raw_evidence"], "values": positive.get("values", {}),
              "lines": old_lines, "assumptions": positive.get("manual_inputs", [])}
    if len(current_lines) != 1:
        return ("assertion-absent" if not current_lines else "evidence-limited"), before, {
            "matches": len(current_lines), "policy": "Exact old assertion at the same line scope"
        }
    live = check.check_raw(n, current_lines[0])
    if not live:
        return "evidence-limited", before, {"line": current_lines[0]}
    return ("present" if live["rule"] == positive["rule"] and live["result"] in FINDINGS else "evidence-limited"), before, {
        "line": current_lines[0], "verdict": live["result"], "rule": live["rule"], "values": live.get("values", {})
    }


def run_second(spec, current):
    n = spec["caseNumber"]
    check = plan(spec["planDirectory"], "check_history.py")
    entry = json.loads(Path(spec["audit"]).read_text())
    raw_path = check.EVAL / entry["raw"]["file"]
    round_number = entry["raw"]["round"]
    if not fixture_matches(spec, raw_path, round_number):
        raise ValueError("Raw path or round differs from the registered view")
    events = check.read_round(raw_path, round_number)
    old = (check.EVAL / entry["historicalOutput"]["file"]).read_text().splitlines()
    (at, line), (verdict, evidence) = check.check(n, old, events)
    (_, _), (negative, _) = check.check(n, old, check.negative_fixture(events, n))
    before = {"line": line, "lineNumber": at, "verdict": verdict, "measurement": evidence,
              "negativeControl": negative}
    if verdict not in FINDINGS or negative in FINDINGS:
        return "positive-control-missed", before, None
    if not entry["productOutput"]:
        return "evidence-limited", before, {"reason": "Historic assertion was only in the uncapped audit prompt"}
    try:
        (at, line), (live, evidence) = check.check(n, current.splitlines(), events)
    except ValueError as error:
        # The reused selector raises a pair of pattern and match count.
        if len(error.args) == 1 and isinstance(error.args[0], tuple) and len(error.args[0]) == 2:
            pattern, matches = error.args[0]
            return ("assertion-absent" if matches == 0 else "evidence-limited"), before, {
                "pattern": pattern, "matches": matches
            }
        raise
    old_rows = set(before["measurement"].get("rawLineNumbers", []))
    live_rows = set(evidence.get("rawLineNumbers", []))
    if live in FINDINGS and old_rows and live_rows and not old_rows.intersection(live_rows):
        return "evidence-limited", before, {"reason": "Current witness did not use the same raw evidence", "measurement": evidence}
    return ("present" if live in FINDINGS else "cleared" if live == "clean" else "evidence-limited"), before, {
        "line": line, "lineNumber": at, "verdict": live, "measurement": evidence
    }


def raw_rows(events, spell, kind, src=None, dst=None):
    return [row for row in events if row.spell == str(spell) and row.kind == kind
            and (src is None or row.src == src) and (dst is None or row.dst == dst)]


def participant(text, name):
    ids = re.findall(r'<unit id="(\d+)" name="' + re.escape(name) + r'"', text)
    return ids[0] if len(set(ids)) == 1 else None


def timeline_rows(text, second, tag, actor_pid=None):
    stamp = f"{second // 60}:{second % 60:02}"
    actor = rf"\s+{actor_pid}\(" if actor_pid else ""
    return re.findall(rf"^\s*{stamp}\s+(?:\[YOU\]\s+)?\[{tag}\]{actor}[^\n]*", text, re.M)


def manual_witness(recipe, events, spec):
    case = recipe["recipe"]
    if case == "shortened-aura":
        cast, = [r for r in raw_rows(events, recipe["spell"], "SPELL_CAST_SUCCESS") if r.t // 1000 == recipe["second"]]
        ending, = [r for r in raw_rows(events, recipe["spell"], "SPELL_AURA_BROKEN_SPELL", dst=cast.src)
                   if cast.t < r.t < cast.t+8000 and r.a[12] == recipe["cause"]]
        return {"lines": [cast.n, ending.n], "start": cast.t // 1000,
                "durationMs": ending.t-cast.t, "actor": cast.a[2]}
    if case == "shield-span":
        cast, = [r for r in raw_rows(events, recipe["press"], "SPELL_CAST_SUCCESS")
                 if r.t // 1000 == recipe["pressSecond"] and r.src == r.dst]
        holder, = {r.dst for r in raw_rows(events, recipe["carrier"], "SPELL_AURA_APPLIED", src=cast.src)
                   if r.t == cast.t and r.a[6] == recipe["recipient"]}
        absorbs = [(r, a) for r in events if r.dst == holder and recipe["second"]*1000 <= r.t < recipe["endSecond"]*1000
                   and (a := r.absorb()) and a[:2] == (cast.src, recipe["spell"]) and a[2] > 0]
        if not absorbs:
            raise ValueError("No original caster-to-beneficiary absorb witnesses")
        return {"lines": [cast.n]+[r.n for r, _ in absorbs], "recipient": recipe["recipient"],
                "witnessMs": [r.t for r, _ in absorbs]}
    if case == "shield-pool":
        observed = []
        for second in recipe["seconds"]:
            applied, = [r for r in raw_rows(events, recipe["spell"], "SPELL_AURA_APPLIED")
                        if r.a[6] == recipe["recipient"] and r.t // 1000 == second]
            ended, = [r for r in raw_rows(events, recipe["spell"], "SPELL_AURA_REMOVED", applied.src, applied.dst)
                      if 0 < r.t-applied.t < 8000]
            absorbs = [(r,a) for r in events if r.dst == applied.dst and applied.n < r.n < ended.n
                       and (a := r.absorb()) and a[:2] == (applied.src, recipe["spell"])]
            pool = int(applied.a[13])-int(ended.a[13])
            if pool <= 0 or sum(a[2] for _,a in absorbs) != pool:
                raise ValueError("Absorption must reconcile with the shield pool")
            observed.append({"second": second, "source": applied.a[2], "recipient": applied.a[6],
                             "lines": [applied.n]+[r.n for r,_ in absorbs]+[ended.n], "absorbed": pool})
        return {"absorbs": observed}
    if case == "trinket-history":
        name, second = recipe["recipient"], recipe["second"]
        cast, = [r for r in raw_rows(events, recipe["trinket"], "SPELL_CAST_SUCCESS")
                 if r.a[2] == name and r.t // 1000 == second]
        ended, = [r for r in raw_rows(events, recipe["spell"], "SPELL_AURA_REMOVED", dst=cast.src)
                  if r.t == cast.t and r.n < cast.n]
        aura, = [r for r in raw_rows(events, recipe["trinket"], "SPELL_AURA_APPLIED", src=cast.src, dst=cast.src)
                 if r.t == cast.t and ended.n < r.n < cast.n]
        return {"lines": [ended.n, aura.n, cast.n], "name": name, "second": second}
    if case == "owner-kick":
        cast = [r for r in raw_rows(events, recipe["spell"], "SPELL_CAST_SUCCESS") if r.a[2] == spec["owner"]]
        interrupts = raw_rows(events, recipe["spell"], "SPELL_INTERRUPT", src=cast[0].src) if cast else []
        if not cast or not interrupts:
            raise ValueError("Player's substituted kick was not observed")
        return {"lines": [r.n for r in cast+interrupts], "castTimesMs": [r.t for r in cast],
                "player": spec["owner"]}
    raise ValueError("Unregistered manual case")


def assess_manual(recipe, text, witness):
    case = recipe["recipe"]
    name = re.escape(recipe["name"])
    if case == "shortened-aura":
        actor = participant(text, witness["actor"])
        lines = [line for line in timeline_rows(text, witness["start"], "PRESS", actor)
                 if recipe["name"] in line] if actor else []
        if len(lines) != 1:
            return None
        duration = re.search(r"lasts ([\d.]+)s", lines[0])
        if not duration:
            return None
        return {"bad": float(duration[1])*1000 > witness["durationMs"]+1000,
                "lines": lines, "printedSeconds": float(duration[1])}
    if case == "shield-span":
        sec = recipe["second"]
        stamp = f"{sec//60}:{sec%60:02}"
        lines = re.findall(rf"^\s*\[KILL WINDOW\] {stamp}[–-][^\n]*"
                           + re.escape(witness["recipient"])+r"[^\n]*", text, re.M)
        if len(lines) != 1:
            return None
        intervals = re.findall(r"defenseless (\d+):(\d\d)[–-](\d+):(\d\d)", lines[0])
        covers = any((60*int(a)+int(b))*1000 <= at < (60*int(c)+int(d))*1000
                     for a,b,c,d in intervals for at in witness["witnessMs"])
        return {"bad": covers, "lines": lines}
    if case == "shield-pool":
        lines = []
        for evidence in witness["absorbs"]:
            source = participant(text, evidence["source"])
            target = participant(text, evidence["recipient"])
            if not source or not target:
                return None
            matches = [line for line in timeline_rows(text, evidence["second"], "ENEMY DEF", source)
                       if re.search(rf"{name} → {target}\(", line)]
            if len(matches) != 1:
                return None
            lines.extend(matches)
        amounts = [re.search(r"\(absorb ([\d.]+)k", line) for line in lines]
        return {"bad": any(not amount or abs(float(amount[1])*1000 - event["absorbed"]) >= 1000
                           for amount,event in zip(amounts,witness["absorbs"])), "lines": lines}
    if case == "trinket-history":
        target = participant(text, witness["name"])
        if not target:
            return None
        start = witness["second"]
        anchor = f"{start//60}:{start%60:02}"
        lines = re.findall(rf"^\d+:\d+\s+\[CC ON TEAM\]\s+{target}\([^\n]*last used {anchor}[^\n]*", text, re.M)
        if not lines:
            return None
        return {"bad": any(not re.search(rf"last used {anchor}[^;)\n]*{name}", line)
                           for line in lines), "lines": lines}
    if case == "owner-kick":
        # In a resource row the unprefixed rdy/cd token belongs to the owner.
        lines = re.findall(r"^\s*\[RES\] rdy:.*", text, re.M)
        if not lines or participant(text, witness["player"]) is None:
            return None
        named = [line for line in lines if re.search(rf"(?:[,Δ]\s*[+-]?|\b(?:rdy|cd):[+-]?){name}(?:[, (]|$)", line)]
        return {"bad": not named, "resourceRows": len(lines), "lines": named[:4]}
    raise ValueError("Unregistered manual predicate")


def run_manual(spec, current, measurement=None):
    recipe = spec["manual"]
    parser = plan(spec["planDirectory"], "check_history.py")
    if recipe["recipe"] == "raw-assertion":
        return run_evidence_recipe(spec, recipe, current, parser, measurement)
    old = Path(spec["audit"]).read_text()
    archive, owner = old.splitlines()[:2]
    if Path(archive).resolve() != Path(spec["archive"]).resolve() or owner != spec["owner"]:
        raise ValueError("Manual old context does not match the registered raw log")
    events = parser.read_round(Path(archive), spec["round"])
    witness = manual_witness(recipe, events, spec)
    before = assess_manual(recipe, old, witness)
    if not before or not before["bad"]:
        return "positive-control-missed", before, None
    before["witness"] = witness
    live = assess_manual(recipe, current, witness)
    return ("assertion-absent" if live is None else "present" if live["bad"] else "cleared"), before, live


def run(item):
    result = {"id": item["id"], "method": "scoped-replay"}
    try:
        spec = item["spec"]
        execute = run_manual if spec.get("manual") else run_first if spec["caseNumber"] <= 28 else run_second
        status, before, current = execute(spec, item["current"], item.get("measurement")) if spec.get("manual") else execute(spec, item["current"])
        result.update(status=status, before=before, current=current)
    except (AssertionError, ValueError, KeyError, IndexError, OSError) as error:
        result.update(status="evidence-limited", note=str(error))
    return result


if __name__ == "__main__":
    json.dump([run(item) for item in json.load(sys.stdin)], sys.stdout, ensure_ascii=False)
