"""Read selected raw rows, check their relationships, then compare two renderings."""
from pathlib import Path
import csv
from functools import lru_cache
import re

def row_field(row, index):
    return row.a[index] if len(row.a) > index else None


def select_event(rows, fixture):
    offset = fixture["ms"]
    labels = fixture.get("fields", {})
    matches = [
        row for row in rows
        if row.kind == fixture["event"]
        and offset == row.t
        and all(row_field(row, int(index)) == value for index, value in labels.items())
        and ("absorb" not in fixture or row.absorb() == tuple(fixture["absorb"]))
    ]
    # An exact duplicate log row is OK for identity, not for line-order evidence.
    if len(matches) != 1:
        raise ValueError(f"Raw selector has {len(matches)} rows at {offset} ms")
    return matches[0]


def validate_relation(events, rule):
    left, right = [events[key] for key in rule["between"]]
    if "deltaMs" in rule:
        lo, hi = rule["deltaMs"]
        if not lo <= right.t-left.t <= hi:
            raise ValueError("Selected events do not have the claimed relative timing")
    if rule.get("ordered") and left.n >= right.n:
        raise ValueError("Selected events have a different raw line order")
    for a, b in rule.get("same", []):
        value = row_field(left, a)
        if not value or value != row_field(right, b):
            raise ValueError("Selected rows do not bind to the same identity")
    for a, b in rule.get("different", []):
        lvalue, rvalue = row_field(left, a), row_field(right, b)
        if not lvalue or not rvalue or lvalue == rvalue:
            raise ValueError("Actors required to differ have the same raw identity")
    if rule.get("shieldRecipient"):
        absorbed = right.absorb()
        if (not absorbed or absorbed[:2] != (left.src, left.spell)
                or absorbed[2] <= 0 or right.dst != left.dst):
            raise ValueError("Absorb witness does not bind to the same shield and beneficiary")


@lru_cache(maxsize=12)
def table_contains(path, keys):
    with Path(path).open(newline="") as stream:
        return [row for row in csv.DictReader(stream) if all(row[field] == value for field, value in keys)]


def item_definition(rows, events, item):
    tables = item["tables"]
    caster = events[item["caster"]].src
    gear = [r.n for r in rows if r.kind == "COMBATANT_INFO" and r.a[1] == caster
            and re.search(rf"\({item['item']},\d+,\(", ",".join(r.a))]
    item_exists = table_contains(tables["ItemXItemEffect"], (
        ("ItemID", str(item["item"])), ("ItemEffectID", str(item["effect"])),
    ))
    effect = table_contains(tables["ItemEffect"], (
        ("ID", str(item["effect"])), ("SpellID", str(item["spell"])), ("TriggerType", "0"),
    ))
    cd = table_contains(tables["SpellCooldowns"], (("SpellID", str(item["spell"])), ("DifficultyID", "0")))
    cooldowns = {int(row["RecoveryTime"]) for row in cd if row["AuraSpellID"] == "0"}
    if not gear or len(item_exists) != 1 or len(effect) != 1 or len(cooldowns) != 1 or min(cooldowns) < item["minCooldownMs"]:
        raise ValueError("Item, equipped actor and authoritative spell cooldown did not reconcile")
    return {"key": "itemDefinition", "gearLines": gear, "cooldownMs": min(cooldowns), "item": item["item"]}


def verify_fixtures(rows, recipe):
    if not recipe["events"]:
        raise ValueError("Raw assertion needs at least one selected raw event")
    events = {key: select_event(rows, fixture) for key, fixture in recipe["events"].items()}
    for relation in recipe.get("relations", []):
        validate_relation(events, relation)
    for excluded in recipe.get("noEvents", []):
        if any(row.kind == excluded["event"] and all(
            row_field(row, int(index)) == value for index, value in excluded["fields"].items()
        ) for row in rows):
            raise ValueError("A disqualifying raw event was observed")
    witnesses = [{"key": key, "line": row.n, "ms": row.t, "event": row.kind,
                  "actor": row.src, "target": row.dst, "spell": row.spell} for key, row in events.items()]
    if recipe.get("itemDefinition"):
        witnesses.append(item_definition(rows, events, recipe["itemDefinition"]))
    return witnesses


def substitute_units(expression, text, units):
    for symbol, participant in units.items():
        pids = set(re.findall(r'<unit id="(\d+)" name="' + re.escape(participant) + r'"', text))
        if len(pids) != 1:
            raise ValueError("Cannot identify output unit " + symbol)
        expression = expression.replace("<<" + symbol + ">>", next(iter(pids)))
    return expression


def match_trace(text, probe, units, measurement=None):
    def lines(pattern):
        if not pattern:
            return []
        expression = substitute_units(pattern, text, units)
        return [match.group(0).strip() for match in re.finditer(expression, text, re.MULTILINE)]

    anchors = lines(probe["anchor"])
    if len(anchors) != probe.get("anchorCount", 1):
        return {"state": "absent" if not anchors else "ambiguous", "anchors": anchors[:4]}
    if "numeric" in probe:
        if not measurement:
            return {"state": "ambiguous", "anchors": anchors, "reason": "Shared measurement unavailable"}
        pattern = substitute_units(probe["numeric"], text, units)
        values = [float(m.group(1)) for anchor in anchors if (m := re.search(pattern, anchor))]
        if len(values) != len(anchors):
            return {"state": "ambiguous", "anchors": anchors, "reason": "Original field unobserved"}
        expected = measurement["value"]
        lower_bound = probe.get("lowerBound", False)
        bad = any(value < expected if lower_bound else value != expected for value in values)
        return {"state": "bad" if bad else "consistent", "anchors": anchors, "measurement": measurement,
                "printed": values, "textRemoved": lower_bound and not bad}
    if "required" in probe:
        witnesses = lines(probe["required"])
        bad = len(witnesses) < probe.get("minimum", 1)
    else:
        pattern = substitute_units(probe["forbidden"], text, units)
        witnesses = [anchor for anchor in anchors if re.search(pattern, anchor)]
        bad = bool(witnesses)
    return {"state": "bad" if bad else "consistent", "anchors": anchors, "witnesses": witnesses,
            "textRemoved": not bad and "forbidden" in probe}


def compare_traces(old, current, recipe, raw, measurement=None):
    before = [match_trace(old, probe, recipe.get("units", {}), measurement) for probe in recipe["probes"]]
    if any(row.get("reason") == "Shared measurement unavailable" for row in before):
        return "evidence-limited", {"comparisons": before, "raw": raw}, None
    if measurement and recipe.get("refuteOnConsistent") and all(row["state"] == "consistent" for row in before):
        live = [match_trace(current, probe, recipe.get("units", {}), measurement) for probe in recipe["probes"]]
        return "historical-claim-refuted", {"comparisons": before, "raw": raw}, {"comparisons": live}
    if any(row["state"] != "bad" for row in before):
        return "positive-control-missed", {"comparisons": before, "raw": raw}, None
    live = [match_trace(current, probe, recipe.get("units", {}), measurement) for probe in recipe["probes"]]
    if recipe.get("auditOnly"):
        status = "evidence-limited"
    elif any(row["state"] == "bad" for row in live):
        status = "present"
    elif any(row["state"] == "ambiguous" for row in live):
        status = "evidence-limited"
    elif any(row["state"] == "absent" or row.get("textRemoved") for row in live):
        status = "assertion-absent"
    else:
        status = "cleared"
    return status, {"comparisons": before, "raw": raw, "warning": recipe.get("warning", False)}, {
        "comparisons": live,
        **({"reason": "Historical claim was only present in the uncapped audit prompt"} if recipe.get("auditOnly") else {}),
    }


def negative_controls(rows, old, recipe, measurement=None):
    units = recipe.get("units", {})
    witnesses = [select_event(rows, fixture) for fixture in recipe["events"].values()]
    raw_rejected = 0
    for witness in witnesses:
        without = [row for row in rows if row.n != witness.n]
        try:
            verify_fixtures(without, recipe)
        except ValueError:
            raw_rejected += 1

    scope_rejected = 0
    corrected = 0
    for probe in recipe["probes"]:
        pattern = substitute_units(probe["anchor"], old, units)
        shifted = re.sub(pattern, "", old, flags=re.MULTILINE)
        try:
            scope_state = match_trace(shifted, probe, units, measurement)["state"]
        except ValueError as error:
            if not str(error).startswith("Cannot identify output unit "):
                raise
            scope_state = "missing unit"
        if scope_state in {"absent", "missing unit"}:
            scope_rejected += 1
        if "forbidden" in probe:
            bad = substitute_units(probe["forbidden"], old, units)
            mutated = re.sub(pattern, lambda match: re.sub(bad, "corrected evidence", match[0]), old, flags=re.MULTILINE)
            if match_trace(mutated, probe, units, measurement)["state"] == "consistent":
                corrected += 1
        if "numeric" in probe and measurement:
            label = substitute_units(probe["numeric"], old, units)
            def correct(anchor):
                def change(match):
                    i, j = match.span(1)
                    return anchor[i:j].replace(match[1], str(measurement["value"]), 1)
                value = re.search(label, anchor)
                if value:
                    left, right = value.span(1)
                    return anchor[:left] + change(value) + anchor[right:]
                return anchor
            mutated = re.sub(pattern, lambda match: correct(match[0]), old, flags=re.MULTILINE)
            if match_trace(mutated, probe, units, measurement)["state"] == "consistent":
                corrected += 1
    return {"rawRejected": raw_rejected, "rawAttempts": len(witnesses),
            "scopeRejected": scope_rejected, "scopeAttempts": len(recipe["probes"]), "correctedOutput": corrected}


def run_evidence_recipe(spec, recipe, current, parser, measurement=None):
    archive_context = Path(spec["audit"]).read_text()
    archive, owner = archive_context.splitlines()[:2]
    if Path(archive).resolve() != Path(spec["archive"]).resolve() or owner != spec["owner"]:
        raise ValueError("Manual old context does not match the registered raw log")
    events = parser.read_round(Path(archive), spec["round"])
    raw = verify_fixtures(events, recipe)
    old = Path(recipe["oldOutput"]).read_text() if recipe.get("oldOutput") else archive_context
    return compare_traces(old, current, recipe, raw, measurement)
