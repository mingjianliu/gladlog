"""Export numeric splits only. Never include roster, match or sample identifiers."""
import json
import sys
from pathlib import Path

from drcheck import PARAMS, prepare_elapsed, metric
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from threadpoolctl import threadpool_limits


def export(root):
    X, y, eligible, groups, dates, lead, seconds = prepare_elapsed(root)
    # Freeze the time-separated model so the shipped weights have a genuine
    # held-out evaluation. No future lead time or player identity as a feature.
    features = np.column_stack((X[:, :10], seconds))
    later = eligible & (dates >= 1796083200000)
    earlier = eligible & (dates < 1796083200000) & ~np.isin(groups, np.unique(groups[later]))
    # Preserve the original disjoint train partition and weights. Evaluate
    # only the held-out rows with supported health, matching scoreRoundRisk.
    no_health = later & ~np.isfinite(features[:, 0])
    later = later & ~no_health
    if not earlier.any() or not later.any():
        raise ValueError("need disjoint historical and evaluation groups")
    with threadpool_limits(limits=1):
        model = HistGradientBoostingClassifier(**PARAMS).fit(features[earlier], y[earlier])
        scores = model.predict_proba(features[later])[:, 1]
    trees = []
    for (predictor,) in model._predictors:
        trees.append([[float(n['value'])] if n['is_leaf'] else
                      [int(n['feature_idx']), float(np.clip(n['num_threshold'], -1e308, 1e308)), int(n['left']),
                       int(n['right']), int(n['missing_go_to_left'])] for n in predictor.nodes])
    payload = dict(bias=float(model._baseline_prediction.item()), trees=trees)
    destination = Path(__file__).resolve().parents[3] / 'analysis/src/data/roundRisk.generated.json'
    destination.write_text(json.dumps(payload, separators=(',', ':'), allow_nan=False)+'\n')
    out = root/'product'
    out.mkdir(exist_ok=True)
    np.asarray(scores, dtype='<f8').tofile(out/'heldout.f64')
    np.flatnonzero(later).astype('<i4').tofile(out/'heldout.i32')
    results = dict(abstained=int(no_health.sum()), train=int(earlier.sum()), test=metric(y[later], scores),
                   early=metric(y[later & (lead >= 2)], scores[lead[later] >= 2]))
    (out/'risk-eval.json').write_text(json.dumps(results, indent=2))
    print(results)


if __name__ == '__main__':
    export(Path(sys.argv[1]))
