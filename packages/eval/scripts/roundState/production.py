"""Gate complete product captures. Never mix a partial run with its reference."""
import json
import sys
from collections import Counter
from pathlib import Path

from compare import compare


def summarize(root):
    target = root / 'product'
    paired = compare(target)
    manifest = json.loads((target / 'manifest.json').read_text())
    if manifest != json.loads((root / 'manifest.json').read_text()):
        raise ValueError("wrong manifest")
    changes = []
    cast_findings = []
    unresolved_casts = []
    state_failures = []
    # Timing is shared across observers, unlike the peer window. Keep counts
    # by start separate from input counts and flag disagreement for review.
    timing_by_start = {}
    timing_conflicts = []
    totals = Counter()
    coverage = Counter()
    for i in range(1, len(manifest)+1):
        current = json.loads((target/'components/arms'/f'{i}.json').read_text())
        before = json.loads((root/'components/arms'/f'{i}.json').read_text())
        if current['start'] != before['start'] or current['id'] != before['id']:
            raise ValueError(f"wrong round {i}")
        if (target/'text'/f'{i}.txt').stat().st_size != current['arms']['both']['bytes']:
            raise ValueError(f"missing rendered output for {i}")
        if 'castFindings' not in current or len(current['castFindings']) != current['health'].get('castAlerts'):
            raise ValueError(f"Missing or inconsistent raw cast check at view {i}")
        audit = current.get('stateAudit', {})
        for key, count in [('failures', 'stateFailures'), ('cooldown', 'cooldownConflicts'),
                           ('spatial', 'positionConflicts')]:
            if not isinstance(audit.get(key), list) or len(audit[key]) != current['health'].get(count):
                raise ValueError(f"Missing or inconsistent state check at view {i}")
        state_failures.extend(dict(view=i, **item) for item in audit['failures'])
        for item in current['castFindings']:
            bucket = unresolved_casts if item['rule'] == 'unresolved-stasis-cast' else cast_findings
            bucket.append(dict(view=i, **item))
        for arm, result in current['arms'].items():
            actual = set(result['hits'])
            reference = set(before['arms'][arm]['hits'])
            if actual != reference:
                changes.append(dict(view=i, arm=arm, added=sorted(actual-reference),
                                    removed=sorted(reference-actual)))
        timing = {k: current['health'][k] for k in ('variants', 'checkedHits')}
        if timing_by_start.setdefault(current['start'], timing) != timing:
            timing_conflicts.append(i)
        for name,n in current['health'].items():
            totals[name] += n
            coverage[name] += int(n>0)
    return dict(stateFailures=state_failures, castFindings=cast_findings, unresolvedCasts=unresolved_casts,
                arms=paired, viewCoverage=coverage, viewTotals=totals,
                timingByStart=dict(
                    starts=len(timing_by_start),
                    withVariants=sum(t['variants'] > 0 for t in timing_by_start.values()),
                    variants=sum(t['variants'] for t in timing_by_start.values()),
                    checkedHits=sum(t['checkedHits'] for t in timing_by_start.values()),
                    conflictingViews=timing_conflicts),
                priorCheckDifferences=changes)


if __name__ == "__main__":
    root = Path(sys.argv[1])
    result = summarize(root)
    (root/'product'/'result.json').write_text(json.dumps(result,indent=2))
    print(json.dumps(result,indent=2))
    if (result['stateFailures'] or result['castFindings'] or result['priorCheckDifferences'] or result['arms']['both']['addedAcrossViews']
            or result['timingByStart']['conflictingViews']):
        raise SystemExit("Review cast findings, changed check keys or inconsistent timing totals before acceptance")
