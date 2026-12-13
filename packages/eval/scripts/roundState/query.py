"""Read-only JSON query for a local coaching client. No language model required."""
import argparse
import gzip
import json
from pathlib import Path


def query(root, view, second, player, skill, mode):
    """The stored live snapshot is quantized down. Never seek into a future frame."""
    if mode not in ("live", "review"):
        raise ValueError("unknown query mode")
    with gzip.open(root/"out"/f"{view}.gz") as f:
        data = json.load(f)
    frames = data["frames"]
    first_death = min((event["t"] for event in data["deaths"]), default=None)
    if not (0 <= second < frames[-1]["t"] + 0.5) or (first_death is not None and second > first_death):
        raise ValueError("time outside sampled round")
    if not (1 <= player <= len(data["players"])):
        raise ValueError("unknown player slot")
    tick = int(second*2)
    frame = frames[tick]
    unit = frame["units"][player-1]
    result = dict(mode=mode, t=frame["t"], startMs=data["start"], player=data["players"][player-1],
                  roster=data["players"], state=unit, lineOfSight="unknown")
    if skill:
        unit["cooldowns"]=[c for c in unit["cooldowns"] if skill == c["id"] or skill.casefold() in c["name"].casefold()]
        if not unit["cooldowns"]:
            result["readiness"]="unknown"
    if unit["pos"]:
        result["sampleDistances"]={p["id"]:round(((unit["pos"][0]-u["pos"][0])**2+
            (unit["pos"][1]-u["pos"][1])**2)**0.5,2)
            for p,u in zip(data["players"],frame["units"]) if u["pos"] and p["id"]!=result["player"]["id"]}
    if mode=="review":
        result["roundReview"]=dict(requestedSecond=second, sampledSecond=frame["t"],
                                   lastSampleSecond=frames[-1]["t"], firstDeathSecond=first_death,
                                   notes=data["notes"],deaths=data["deaths"],candidates=data["candidates"],
                                   differences=data["diff"],evidence={k:data["audit"][k] for k in ("cc","cd","shield")})
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root",type=Path)
    parser.add_argument("view",type=int)
    parser.add_argument("second",type=float)
    parser.add_argument("player",type=int,help="1-based replay slot")
    parser.add_argument("--skill")
    parser.add_argument("--mode",choices=["live","review"],default="live")
    print(json.dumps(query(**vars(parser.parse_args())),ensure_ascii=False))
