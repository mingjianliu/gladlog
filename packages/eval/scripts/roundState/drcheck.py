#!/usr/bin/env python3
"""Compare the rollout's DR-history count with elapsed round time as a control."""
import argparse
import json
import os
from pathlib import Path
from unittest.mock import patch

# This diagnostic runs alongside other components of the same corpus.
for library in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
                "VECLIB_MAXIMUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ[library] = "1"

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score, brier_score_loss
from sklearn.model_selection import GroupKFold
from threadpoolctl import threadpool_limits

import ablate


PARAMS = {
    "max_iter": 45, "max_leaf_nodes": 9, "min_samples_leaf": 80,
    "learning_rate": 0.1, "l2_regularization": 1,
    "random_state": 32, "early_stopping": False,
}
DR_COLUMN = 15


def prepare_elapsed(root):
    elapsed = []
    starts = []
    load = ablate.load

    def record(path):
        match = load(path)
        count = len(match["players"])
        for frame in match["frames"]:
            assert len(frame["units"]) == count
            elapsed.extend([frame["t"]] * count)
            starts.extend([match["start"]] * count)
        return match

    with patch.object(ablate, "load", record):
        X, y, ok, groups, dates, lead = ablate.prepare(root)
    assert X.shape[1] == 16 and np.array_equal(dates, starts)
    t = np.asarray(elapsed, dtype=float)
    assert len(t) == len(X) and np.isfinite(t).all() and (t >= 0).all()
    return X, y, ok, groups, dates, lead, t


def metric(y, p):
    return {
        "n": len(y),
        "positive": int(y.sum()),
        "AP": float(average_precision_score(y, p)) if y.any() else None,
        "brier": float(brier_score_loss(y, p)),
    }


def deltas(base, expanded):
    return {k: expanded[k] - base[k] for k in ("AP", "brier")
            if expanded[k] is not None and base[k] is not None}


def examine(root):
    X, y, ok, groups, dates, lead, t = prepare_elapsed(root)
    common = np.column_stack((X[:, :10], t))
    variants = {
        "full_elapsed": common,
        "full_elapsed_dr": np.column_stack((common, X[:, DR_COLUMN])),
    }
    folds = list(GroupKFold(5).split(X, y, groups))
    assert all(not set(groups[a]) & set(groups[b]) for a, b in folds)
    predictions = {name: np.empty(len(y)) for name in variants}
    december = {}
    masks = {"all": ok, "lead_at_least_2s": ok & (lead >= 2)}
    cutoff = 1796083200000
    late = ok & (dates >= cutoff)
    early = ok & (dates < cutoff) & ~np.isin(groups, np.unique(groups[late]))
    with threadpool_limits(limits=1):
        for name, features in variants.items():
            for k, (train, test) in enumerate(folds, 1):
                train = train[ok[train]]
                model = HistGradientBoostingClassifier(**PARAMS)
                model.fit(features[train], y[train])
                predictions[name][test] = model.predict_proba(features[test])[:, 1]
                print(name, "fold", k, flush=True)
            if y[early].any() and y[late].any():
                model = HistGradientBoostingClassifier(**PARAMS)
                model.fit(features[early], y[early])
                december[name] = metric(y[late], model.predict_proba(features[late])[:, 1])

    results = {}
    for group, selector in masks.items():
        by_arm = {name: metric(y[selector], p[selector]) for name, p in predictions.items()}
        results[group] = {**by_arm, "dr_minus_elapsed": deltas(*by_arm.values())}
    results["folds"] = []
    for k, (train, test) in enumerate(folds, 1):
        test = test[ok[test]]
        by_arm = {name: metric(y[test], p[test]) for name, p in predictions.items()}
        results["folds"].append({
            "fold": k, "train_windows": int(ok[train].sum()),
            "test_components": len(set(groups[test])), **by_arm,
            "dr_minus_elapsed": deltas(*by_arm.values()),
        })
    if december:
        results["heldout_december"] = {
            "train_windows": int(early.sum()), **december,
            "dr_minus_elapsed": deltas(*december.values()),
        }
    results["DR_elapsed_correlation"] = float(np.corrcoef(t[ok], X[ok, DR_COLUMN])[0, 1])
    results["DR_by_elapsed"] = [
        {
            "from_s": low, "until_s": high if np.isfinite(high) else None,
            "n": int(sel.sum()), "mean_DR_categories": float(X[sel, DR_COLUMN].mean()),
        }
        for low, high in ((0, 30), (30, 60), (60, 120), (120, np.inf))
        if (sel := ok & (t >= low) & (t < high)).any()
    ]
    results["method"] = {
        "target": "未来 5 秒内实际首死",
        "full": "同 ablate.py 的 10 个核心特征",
        "elapsed": "已解析回放帧的开场相对秒，不使用距首死时间",
        "DR": "已见过的递减类别数，即 len(unit.dr)，不是当前所有类别的精确 DR 或剩余时间",
        "split": "复制 ablate.py GroupKFold(5) 和 12 月日期留出；未跨分组共享已观测角色",
        "parameters": PARAMS,
        "note": "控制开场经过时间只测试它是否解释原提升，不能排除其他活动量或日志覆盖代理变量。",
    }
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    args = parser.parse_args()
    result = examine(args.run)
    output = args.run / "components" / "drcheck.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    tmp = output.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    tmp.replace(output)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
