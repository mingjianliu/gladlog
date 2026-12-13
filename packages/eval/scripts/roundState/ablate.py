"""Paired feature ablations on the same character-held-out folds as risk.py."""
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import average_precision_score, brier_score_loss
from sklearn.model_selection import GroupKFold

from risk import features, load


def extra(u):
    cds = u["cooldowns"]
    mana = next((p for p in u["powers"] if p["type"] == 0 and p["max"] > 0), None)
    return [
        sum(e["kind"] == "burst" for e in u["effects"]),
        sum(c["kind"] == "defensive" and c["state"] == "ready-modeled" for c in cds),
        sum(c["kind"] == "trinket" and c["state"] == "ready-modeled" for c in cds),
        mana["current"] / mana["max"] if mana else np.nan,
        float(bool(u["casting"])), len(u["dr"]),
    ]


def prepare(root):
    rows, labels, keep, groups, dates, leads = [], [], [], [], [], []
    parent = {}
    def find(x):
        parent.setdefault(x,x)
        while x != parent[x]:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    seen=set()
    for path in sorted((root/"out").glob("*.gz"),key=lambda p:int(p.stem)):
        match=load(path)
        team=match["players"]
        group=team[0]["id"]
        for p in team:
            parent[find(p["id"])]=find(group)
        unique=match["start"] not in seen
        seen.add(match["start"])
        deaths=match["deaths"]
        end=min((d["t"] for d in deaths),default=match["frames"][-1]["t"])
        for frame in match["frames"]:
            t=frame["t"]
            for i,(player,u) in enumerate(zip(team,frame["units"])):
                allies=[(p,r) for p,r in zip(team,frame["units"]) if p["side"]==player["side"] and p!=player]
                rows.append(features(u,allies)+extra(u))
                labels.append(any(d["i"]==i and t<d["t"]<=min(t+5,end) for d in deaths))
                leads.append(end-t)
                keep.append(unique and t<end and not u["dead"] and u["hp"]!=0 and (bool(deaths) or t+5<=end))
                groups.append(group)
                dates.append(match["start"])
    return (np.array(rows,dtype=float),np.array(labels),np.array(keep),
            np.array([find(g) for g in groups]),np.array(dates),np.array(leads))


def run(root):
    out=root/"components"
    out.mkdir(exist_ok=True)
    X,y,ok,groups,dates,lead=prepare(root)
    folds=list(GroupKFold(5).split(X,y,groups))
    arms={"full":list(range(10)),"expanded":list(range(16))}
    for j,label in enumerate(["hp","damage","heal","absorb","controls","locks","mitigation","shield","healerCC","distance","burst","defenseCD","trinket","mana","casting","DR"]):
        arms[("minus_" if j<10 else "plus_")+label]=[i for i in range(10) if i!=j]+([j] if j>=10 else [])
    result={}
    # Only one model sees each held-out component. No rebalancing positives.
    def fit(train,test,cols):
        train=train[ok[train]]
        assert not set(groups[train]) & set(groups[test])
        m=HistGradientBoostingClassifier(max_iter=45,max_leaf_nodes=9,min_samples_leaf=80,
            learning_rate=.1,l2_regularization=1,random_state=32,early_stopping=False)
        m.fit(X[train][:,cols],y[train])
        return m.predict_proba(X[test][:,cols])[:,1]
    def metrics(sel,score):
        return dict(n=int(sel.sum()),positive=int(y[sel].sum()),
                    AP=float(average_precision_score(y[sel],score[sel])),
                    brier=float(brier_score_loss(y[sel],score[sel])))
    for name,cols in arms.items():
        score=np.full(len(y),np.nan)
        for train,test in folds:
            score[test]=fit(train,test,cols)
        result[name]=metrics(ok,score)
        result[name]["early"]=metrics(ok & (lead>=2),score)
        result[name]["folds"]=[float(average_precision_score(y[idx][ok[idx]],score[idx][ok[idx]])) for _,idx in folds]
        print(name,result[name]["AP"],flush=True)
        (out/"ablation.json").write_text(json.dumps(result,indent=2))
    # A calendar holdout. Remove every test character from training.
    cutoff=1796083200000 # 2026-12-01 UTC
    later=(dates>=cutoff)&ok
    earlier=(dates<cutoff)&ok&~np.isin(groups,np.unique(groups[later]))
    if y[earlier].sum() and y[later].sum():
        for name,cols in [("hp",[0]),("full",arms["full"]),("expanded",arms["expanded"])]:
            score=np.full(len(y),np.nan)
            score[later]=fit(np.where(earlier)[0],np.where(later)[0],cols)
            result["december_"+name]=metrics(later,score)
            result["december_"+name]["train"]=int(earlier.sum())
    (out/"ablation.json").write_text(json.dumps(result,indent=2))


if __name__=="__main__":
    run(Path(sys.argv[1]))
