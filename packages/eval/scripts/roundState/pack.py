"""Pack the private local viewer. No remote dependencies or uploads."""
import base64
import gzip
import json
import sys
from pathlib import Path


def package(root, ids, name):
    manifest = json.loads((root / "manifest.json").read_text())
    tpl = Path(__file__).with_name("replay.html").read_text()
    before,after = tpl.split("<!--DATA-->")
    meta = []
    extra={}
    for key in ("space","peers","scenario","control","cooldown","defense","querycheck"):
        path=root/"components"/(key+".json")
        if path.is_file():
            extra[key]=json.loads(path.read_text()).get("views",{})
    ablation=root/"components"/"ablation.json"
    comparison=json.loads(ablation.read_text()) if ablation.is_file() else {}
    dr=root/"components"/"drcheck.json"
    if dr.is_file() and comparison:
        control=json.loads(dr.read_text())
        for key in ("full_elapsed","full_elapsed_dr"):
            comparison[key]={**control["all"][key],"early":control["lead_at_least_2s"][key]}
    arms=root/"components"/"arms.json"
    totals=json.loads(arms.read_text()) if arms.is_file() else {}
    with (root / name).open("w") as out:
        out.write(before)
        for index in ids:
            src,key,_,rd,owner,_ = manifest[index-1]
            with gzip.open(root/"out"/f"{index}.gz") as file:
                m=json.load(file)
            scores=json.loads((root/"scores"/f"{index}.json").read_text())
            for frame,risk in zip(m["frames"],scores,strict=True):
                for u,p in zip(frame["units"],risk,strict=True):
                    u["risk"]=None if u["dead"] or u["hp"]==0 else p
            audit=m.pop("audit")
            m.pop("text")
            death=m.pop("deaths")
            changed=any(m["diff"].values())
            if audit["defense"] and audit["shield"]:
                life=audit["shield"][0]
                ev=life["evidence"]
                t=(ev["hits"][0]-m["start"])/1000
                m["focus"]={"t":t,"id":life["holderId"]}
                m["notes"].insert(0, f"护盾 {life['spellId']} · {(ev['pressMs']-m['start'])/1000:.3f} 秒按键，{(ev['relistedMs']-m['start'])/1000:.3f} 秒批量重列，{t:.3f} 秒记录到吸收。快照取邻近半秒，可能看不到瞬时效果。")
            elif death:
                m["focus"]={"t":max(0,death[0]["t"]-3),"id":m["players"][death[0]["i"]]["id"]}
            m["components"]={k:v[str(index)] for k,v in extra.items() if isinstance(v,dict) and v.get(str(index))}
            for k,changed_arm in (("cooldown","cdChanged"),("control","ccChanged"),("defense","defense")):
                if audit[changed_arm]:
                    m["components"].setdefault(k,[])
                    if k=="cooldown":
                        m["components"][k].extend(f"{e['spellName']} · {e['rowSecond']} 秒的预测与后续成功施放冲突，原始行 {e['nextPress'].get('lineIndex',0)+1}。" for e in audit["cd"] if e["action"]=="rewritten" and e["nextPress"].get("lineIndex") is not None)
                    elif k=="control":
                        m["components"][k].extend(e["after"] for e in audit["cc"])
                    else:
                        m["components"][k].extend(s for s in m["diff"]["after"] if any(x in s for x in ("[ENEMY DEF]","[KILL WINDOW]","[VULNERABLE]")))
                        if not m["components"][k]:
                            m["components"][k].append("原有防御输出发生变化，详见原文差异。")
            meta.append(dict(id=index,modules=list(m["components"]),key=f"{key} · R{rd} · {owner}",source=src,changed=changed,
                             death=death[0]["t"] if death else None))
            m["notes"].append("时间轴采用当时可见的采样。赛后说明可引用后续事件。模型按角色分组交叉验证，预测首个死亡发生在未来 5 秒且为所选角色的可能性。")
            if audit["cdChanged"]:
                m["notes"].append("冷却对账发现更早的成功施放。后续按键只能给出恢复时间的上界。")
            if audit["ccChanged"]:
                m["notes"].append("控制说明包含补充事实。成功施放可证明该次动作发生，无法证明其他技能也能使用。")
            if audit["defense"]:
                m["notes"].append("防御生命周期影响了分析输出，请结合差异区复核。")
            data=json.dumps(m,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
            blob=base64.b64encode(gzip.compress(data,compresslevel=4)).decode()
            out.write(f'<script type="application/octet-stream" id="r{len(meta)-1}">{blob}</script>\n')
        out.write('<script>window.totals='+json.dumps(totals)+';window.comparison='+json.dumps(comparison)+';window.matches='+json.dumps(meta,ensure_ascii=False).replace('<','\\u003c')+""";
window.loadMatch=async i=>{
const bytes=Uint8Array.from(atob(document.getElementById("r"+i).textContent),c=>c.charCodeAt(0));
const data=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
return new Response(data).json();
};
</script>""")
        out.write(after)


if __name__=="__main__":
    root=Path(sys.argv[1])
    manifest=json.loads((root/"manifest.json").read_text())
    ids=list(range(1,len(manifest)+1))
    wanted=["b74d7bf6","1e2d3b73","73296efc","de880322"]
    ids.sort(key=lambda i:wanted.index(manifest[i-1][1]) if manifest[i-1][1] in wanted else len(wanted))
    prefix="components/" if "--components" in sys.argv[2:] else ""
    examples=[int(x) for x in sys.argv[2:] if x!="--components"]
    if prefix:
        for module in ("scenario","defense","control","cooldown","space","peers"):
            path=root/prefix/(module+".json")
            views=json.loads(path.read_text())["views"]
            examples.extend([int(k) for k,v in views.items() if v][:2])
    shortlist=list(dict.fromkeys(ids[:4]+[i for i in ids if i<=4]+examples))
    package(root,shortlist,prefix+"preview.html")
    package(root,ids,prefix+"replay.html")
