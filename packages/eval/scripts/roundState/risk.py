"""Offline diagnostic, requires numpy and scikit-learn. No production weights.
Run after scan.ts. A view is never a second training example for the same round.
"""
import gzip
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score, roc_auc_score, brier_score_loss
from sklearn.model_selection import GroupKFold


def features(unit, allies):
    cap = unit["maxHp"] or 0
    def ratio(k):
        return unit[k] / cap if cap else np.nan
    healers = [a for a in allies if a[0]["healer"]]
    healer = healers[0][1] if len(healers) == 1 else None
    distance = np.nan
    if healer and healer["pos"] and unit["pos"]:
        distance = np.hypot(*(np.array(healer["pos"]) - unit["pos"]))
    return [unit["hp"], ratio("damage"), ratio("heal"), ratio("absorb"),
            len(unit["controls"]), len(unit["locks"]),
            sum(e["kind"] in ("mitigation", "immunity") for e in unit["effects"]),
            sum(e["kind"] == "shield" for e in unit["effects"]),
            len(healer["controls"]) if healer else np.nan, distance]


def load(f):
    with gzip.open(f) as fh:
        return json.load(fh)


def main(root):
    files = sorted((root / "out").glob("*.gz"), key=lambda f:int(f.stem))
    if len(files) != len(json.loads((root / "manifest.json").read_text())):
        raise ValueError("Incomplete run")
    rows, labels, keep, groups, lengths = [], [], [], [], {}
    parent = {}
    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    seen = set()
    for f in files:
        m = load(f)
        # One component for every linked set of characters, even across logs.
        group = m["players"][0]["id"]
        for p in m["players"]:
            parent[find(p["id"])] = find(group)
        unique = m["start"] not in seen
        seen.add(m["start"])
        length = len(m["frames"])*len(m["players"])
        lengths[f.stem] = (len(rows), length, len(m["players"]))
        end = min((d["t"] for d in m["deaths"]), default=m["frames"][-1]["t"])
        for frame in m["frames"]:
            t = frame["t"]
            for i,(player,u) in enumerate(zip(m["players"],frame["units"])):
                allies = [(p,r) for p,r in zip(m["players"],frame["units"]) if p["side"]==player["side"] and p!=player]
                rows.append(features(u, allies))
                labels.append(any(d["i"]==i and t<d["t"]<=min(t+5,end) for d in m["deaths"]))
                # Include competing outcomes at first death, drop censored tails.
                keep.append(unique and t<end and not u["dead"] and u["hp"]!=0 and (bool(m["deaths"]) or t+5<=end))
                groups.append(group)
    X = np.array(rows,dtype=float)
    y, keep = np.array(labels), np.array(keep)
    groups = np.array([find(g) for g in groups])
    _,sizes=np.unique(groups,return_counts=True)
    print("rounds, components, largest component fraction",len(seen),len(sizes),max(sizes)/len(groups),flush=True)
    results={"rounds":len(seen),"eligible":int(keep.sum()),"positive":int(y[keep].sum()),"components":len(sizes),
             "hpCoverage":float(np.isfinite(X[keep,0]).mean())}
    for name,n in [("hp",1),("hp_and_flows",4),("state",X.shape[1])]:
        score = np.full(len(rows),np.nan)
        for train,test in GroupKFold(5).split(X,y,groups):
            train=train[keep[train]]
            assert not set(groups[train]) & set(groups[test])
            model=HistGradientBoostingClassifier(max_iter=45,max_leaf_nodes=9,min_samples_leaf=80,
                learning_rate=.1,l2_regularization=1,random_state=32,early_stopping=False)
            model.fit(X[train,:n],y[train])
            score[test]=model.predict_proba(X[test,:n])[:,1]
        yy,pp=y[keep],score[keep]
        results[name]={"AP":float(average_precision_score(yy,pp)),"AUC":float(roc_auc_score(yy,pp)),
                       "Brier":float(brier_score_loss(yy,pp))}
        print(name,results[name],flush=True)
    (root/"risk.json").write_text(json.dumps(results,indent=2))
    out=root/"scores"
    out.mkdir(exist_ok=True)
    for id,(i,n,k) in lengths.items():
        (out/(id+".json")).write_text(json.dumps(score[i:i+n].reshape(-1,k).round(6).tolist()))


if __name__=="__main__":
    main(Path(sys.argv[1]))
