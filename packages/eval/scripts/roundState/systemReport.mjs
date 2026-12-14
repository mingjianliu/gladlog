import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { discoverMechanisms } from "./mechanisms.ts";
import {
  compareInventory,
  compareRounds,
  fingerprint,
} from "./reconciliation.ts";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const add = (obj, key, n = 1) => {
  obj[key] = (obj[key] ?? 0) + n;
};
function atomic(path, data) {
  const tmp = path + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}
function index(items) {
  const result = new Map(items.map((item) => [item.identity, item]));
  assert.equal(items.length, result.size, "Duplicate view or finding");
  return result;
}
export function changes(previous, views, incidents) {
  const current = index(views);
  const hits = index(incidents);
  const delta = {
    first: !previous,
    fresh: [],
    missing: [],
    paired: [],
    outputs: [],
    initial: [],
    added: [],
    persistent: [],
    changed: [],
    absent: [],
    unverified: [],
  };
  if (!previous)
    return { ...delta, initial: [...hits.keys()], fresh: [...current.keys()] };
  assert.equal(previous.schema, 1, "Unsupported baseline");
  const old = index(previous.views);
  const known = index(previous.incidents);
  Object.assign(delta, compareInventory([...old.keys()], [...current.keys()]));
  for (const id of delta.paired) {
    const diff = compareRounds(old.get(id).digest, current.get(id).digest);
    if (
      diff.changed.length ||
      diff.added.length ||
      diff.removed.length ||
      diff.coverageChanged ||
      diff.excess !== old.get(id).digest.excess
    )
      delta.outputs.push({ id, ...diff });
  }
  for (const [id, row] of hits) {
    const before = known.get(id);
    delta[
      !before
        ? "added"
        : before.signature === row.signature
          ? "persistent"
          : "changed"
    ].push(id);
  }
  for (const [id, row] of known) {
    if (hits.has(id)) continue;
    const view = current.get(row.view);
    delta[!view || view.unresolved ? "unverified" : "absent"].push({
      id,
      view: row.view,
      rule: row.rule,
      subject: row.subject,
    });
  }
  return delta;
}
function markdown(summary, mechanisms) {
  const { counts, delta, groups, stats } = summary;
  const lines = [
    "# 对局审计",
    "",
    summary.snapshots
      ? "使用冻结的产品输出重新解析原始日志。"
      : "从原始日志重建产品输出。",
    "共 " +
      summary.sources.length +
      " 份日志，" +
      summary.views.length +
      " 个视角。" +
      (delta.first
        ? "首次建立基线。"
        : "配对 " +
          delta.paired.length +
          "，新增 " +
          delta.fresh.length +
          "，缺失 " +
          delta.missing.length +
          "，产品输出变化 " +
          delta.outputs.length +
          "。"),
    "",
    ["initial", "added", "persistent", "changed", "absent", "unverified"]
      .map(
        (k, i) =>
          ["基线", "新增", "持续", "证据变化", "本次未命中", "无法复核"][i] +
          " " +
          delta[k].length,
      )
      .join(" · "),
    "",
    "同一视角、规则、对象和事件只计一个问题。未命中不代表已修复。首次基线没有新增结论。",
    "",
    "|类别|规则|对象|事件|视角|样例|",
    "|---|---|---|---:|---:|---|",
  ];
  for (const g of groups)
    lines.push(
      "|" +
        [
          g.state,
          g.rule,
          g.subject,
          g.total,
          g.views,
          "[" + g.example + "](" + g.path + ")",
        ]
          .map((x) => String(x).replaceAll("|", "\\|"))
          .join("|") +
        "|",
    );
  lines.push(
    "",
    "## 证据与可行动作",
    "",
    "危机和死亡窗口 " +
      stats.windows +
      "，含至少一个条件成立选项的窗口 " +
      stats.conditionalWindows +
      "。选项按窗口计，同一按键可进入多个窗口。",
    "",
    "~~~json",
    JSON.stringify(stats, null, 2),
    "~~~",
    "",
    "约束只适用于采样时点。条件成立不保证救活，阻塞也不能排除采样间隙的操作。",
    "",
    "## 重复施法机制",
    "",
    "共 " +
      mechanisms.summary.uniqueRows +
      " 个去重间隔，训练集线索 " +
      mechanisms.hypotheses.length +
      "，不同角色上方向与支持度均通过 " +
      mechanisms.hypotheses.filter((h) => h.replicated).length +
      "。关联可能来自玩法、天赋或版本差异。",
    "",
    "~~~json",
    JSON.stringify(mechanisms.summary, null, 2),
    "~~~",
    "",
    "## 核查分母",
    "",
    "~~~json",
    JSON.stringify(counts, null, 2),
    "~~~",
    "",
  );
  return lines.join("\n");
}
export async function publish({
  jobs,
  out,
  verify,
  revision,
  version,
  snapshots,
  expected,
  baseline,
  reportHash = fingerprint(
    ["auditSystem.mjs", "systemReport.mjs"].map((file) =>
      readFileSync(new URL(file, import.meta.url), "utf8"),
    ),
  ),
}) {
  const latest = join(out, "latest.json");
  const previous = baseline
    ? read(resolve(baseline))
    : existsSync(latest)
      ? read(latest)
      : null;
  const samples = new Map();
  const counts = {},
    stats = {
      hp: {},
      position: {},
      windows: 0,
      conditionalWindows: 0,
      causes: {},
      options: {},
      optionEvidence: {},
      findingEvidence: {},
      unknownConstraints: {},
      inventory: 0,
    };
  const views = [],
    incidents = [],
    observations = [],
    clusters = new Map();
  const tokens = new Map();
  for (const job of jobs) {
    const dir = join(out, "cache", job.id);
    const entry = read(join(dir, "complete.json"));
    assert(
      entry.id === job.id && entry.hash === job.hash && entry.views.length,
    );
    for (const item of entry.views) {
      assert.equal(item.name, item.identity + ".json");
      const path = join(dir, item.name);
      const bytes = readFileSync(path);
      assert.equal(
        createHash("sha256").update(bytes).digest("hex"),
        item.checksum,
        "Bad cached output",
      );
      const view = JSON.parse(bytes);
      assert(
        view.identity === item.identity &&
          view.key === item.key &&
          view.archive === job.hash,
      );
      compareRounds(view.digest, view.digest);
      views.push({
        identity: view.identity,
        key: view.key,
        path,
        digest: view.digest,
        unresolved: view.findings.some((h) => h.state === "unresolved"),
      });
      for (const [k, v] of Object.entries(view.counts)) add(counts, k, v);
      stats.inventory += view.inventory.length;
      for (const sample of view.samples)
        for (const k of ["hp", "position"])
          add(stats[k], sample[k].evidence.level);
      for (const w of view.alternatives.windows) {
        stats.windows++;
        add(stats.causes, w.cause);
        if (w.options.some((o) => o.status === "conditional"))
          stats.conditionalWindows++;
        for (const o of w.options) {
          const type = o.status + "|" + o.kind;
          const time = (ms) =>
            ms === null ? "—" : ((ms - view.start) / 1000).toFixed(3) + "s";
          if (!samples.has(type))
            samples.set(type, [
              o.status,
              o.label,
              o.kind,
              time(w.anchorMs),
              time(o.firstEvidenceMs),
              time(o.firstObservedMs),
              path,
            ]);
          add(stats.options, o.status);
          add(stats.optionEvidence, o.evidence.level);
          for (const c of o.constraints)
            if (c.state === "unknown") add(stats.unknownConstraints, c.key);
        }
      }
      for (const r of view.observations) {
        if (r.features)
          r.features = r.features.map((s) => {
            if (!tokens.has(s)) tokens.set(s, s);
            return tokens.get(s);
          });
        observations.push(r);
      }
      const unique = new Map();
      for (const h of view.findings) {
        const id = fingerprint([view.identity, h.key]);
        if (!unique.has(id)) unique.set(id, []);
        unique.get(id).push(h);
      }
      for (const [identity, items] of unique) {
        const { rule, subject, state, evidence, key } = items[0];
        add(stats.findingEvidence, evidence.level);
        const group = fingerprint([rule, subject, state]);
        if (!clusters.has(group))
          clusters.set(group, {
            rule,
            subject,
            state,
            total: 0,
            views: new Set(),
            example: view.key,
            path: "../../cache/" + job.id + "/" + item.name,
          });
        const g = clusters.get(group);
        g.total++;
        g.views.add(view.identity);
        incidents.push({
          identity,
          view: view.identity,
          rule,
          subject,
          state,
          key,
          path,
          detail: items.map((x) => x.detail).join(" · "),
          signature: fingerprint(items.map(fingerprint).sort()),
        });
      }
    }
  }
  if (expected) assert.equal(views.length, expected, "Unexpected view count");
  const delta = changes(previous, views, incidents);
  const groups = [...clusters.values()]
    .map((g) => ({ ...g, views: g.views.size }))
    .sort((a, b) => b.total - a.total);
  const selected = new Set([
    ...delta.initial,
    ...delta.added,
    ...delta.changed,
  ]);
  const queue = incidents
    .filter((h) => selected.has(h.identity) && h.state !== "unresolved")
    .map((h) => ({
      sourceKey: h.identity,
      title: h.rule + " · " + h.subject,
      evidence: [{ kind: "audit", path: h.path, anchor: h.key }],
    }));
  console.log(
    "Aggregating",
    views.length,
    "views and",
    observations.length,
    "intervals",
  );
  tokens.clear();
  const mechanisms = discoverMechanisms(observations);
  const run = randomUUID(),
    dir = join(out, "runs", run);
  const summary = {
    schema: 1,
    run,
    reportHash,
    revision,
    version,
    snapshots,
    baseline: previous?.run,
    sources: jobs.map(({ file, hash, id }) => ({ file, hash, id })),
    views,
    incidents,
    groups,
    counts,
    stats,
    delta,
    dir,
  };
  await verify();
  mkdirSync(dir, { recursive: true });
  atomic(join(dir, "intake.json"), JSON.stringify(queue));
  atomic(join(dir, "mechanisms.json"), JSON.stringify(mechanisms));
  atomic(join(dir, "REPORT.md"), markdown(summary, mechanisms));
  atomic(
    join(dir, "index.html"),
    dashboard(summary, mechanisms, [...samples.values()]),
  );
  const data = JSON.stringify(summary);
  atomic(join(dir, "summary.json"), data);
  atomic(latest, data);
  console.log(dir, {
    incidents: incidents.length,
    queue: queue.length,
    views: views.length,
  });
}
// The offline report carries no scripts or requests from log data. View details
// are local relative links. A known-positive queue remains separate from flags.
export function dashboard(summary, mechanisms, examples) {
  const { views, incidents, stats, delta } = summary;
  const rowOf = new Map(views.map((v) => [v.identity, v]));
  const status = {
    conflict: "证据冲突",
    review: "需复核",
    unresolved: "证据不足",
  };
  const rules = {
    "sync-detail-labels-other-holder-as-yours": "技能持有人误标",
    "dispel-wrong-group": "驱散分组错误",
    shield: "吸收与防御窗口",
    fixed: "标称冷却与重施",
  };
  const phase = new Map();
  for (const [k, v] of Object.entries({
    added: "新增",
    initial: "基线",
    persistent: "持续",
    changed: "有变化",
  }))
    for (const id of delta[k]) phase.set(id, v);
  const link = (path) =>
    "../../cache/" + path.split(/[\\/]/).slice(-2).join("/");
  const rows = incidents.map((x) => [
    phase.get(x.identity),
    status[x.state],
    rules[x.rule] ?? x.rule,
    x.subject,
    rowOf.get(x.view).key,
    x.detail,
    link(x.path),
  ]);
  const pct = (x) => (100 * x).toFixed(1) + "%";
  const signals = mechanisms.hypotheses.map((h) => [
    h.replicated ? "保留组复现" : "仅训练线索",
    h.name + " · " + h.spec,
    h.feature,
    h.build ?? "无版本头",
    pct(h.train.difference),
    pct(h.holdout.difference),
    String(h.holdout.withinActor.matchedActors),
  ]);
  const label = {
    observed: "实按",
    conditional: "条件成立",
    blocked: "采样点均受阻",
    unknown: "证据不足",
    hypothesis: "移动假设",
  };
  const summaryText = Object.entries(stats.options)
    .map(([k, n]) => label[k] + " " + n)
    .join(" · ");
  const cells = [
    ["视角", views.length],
    ["证据冲突", incidents.filter((x) => x.state === "conflict").length],
    ["需复核", incidents.filter((x) => x.state === "review").length],
    ["证据不足", incidents.filter((x) => x.state === "unresolved").length],
  ];
  const panels = [
    {
      title: "报警明细",
      caption: delta.first
        ? "首次建立基线。一个视角可能有多个问题，报警需结合原始证据解读。"
        : "上次未覆盖的新视角 " +
          delta.fresh.length +
          "，本次缺失 " +
          delta.missing.length +
          "。原报警未命中 " +
          delta.absent.length +
          "，无法复核 " +
          delta.unverified.length +
          "。",
      head: ["变化", "分级", "检查", "对象", "视角", "证据", "详情"],
      rows,
      links: true,
    },
    {
      title: "危机与死亡",
      caption:
        stats.windows +
        " 个窗口，" +
        stats.conditionalWindows +
        " 个窗口至少有一个条件成立的选项。" +
        summaryText +
        "。每类和每种动作各取一例，采样成立不保证改变结局。",
      head: [
        "证据",
        "动作",
        "类型",
        "窗口锚点",
        "首个有据时点",
        "实际按键",
        "详情",
      ],
      rows: examples.map(([state, name, kind, t, first, actual, path]) => [
        label[state],
        name,
        kind,
        t,
        first,
        actual,
        link(path),
      ]),
      links: true,
    },
    {
      title: "机制线索",
      caption:
        "同专精、技能、充能上限和版本分组。两列差值均为出现与未出现该特征时的未解释提前重施率之差。角色隔离不能消除玩法差异。",
      head: [
        "结论",
        "技能 · 专精",
        "特征",
        "版本",
        "训练差",
        "保留差",
        "保留组内可配对角色",
      ],
      rows: signals.sort(
        (a, b) => Number(b[0] === "保留组复现") - Number(a[0] === "保留组复现"),
      ),
    },
    {
      title: "视角索引",
      caption:
        "按开局时间或文件名搜索。完整记录包含按键、约束、血量与位置采样和重复施法间隔。",
      head: ["视角", "覆盖", "状态", "详情"],
      rows: views.map((v) => [
        v.key,
        delta.fresh.includes(v.identity) ? "新增或基线" : "配对",
        v.unresolved ? "有未解记录" : "已扫描",
        link(v.path),
      ]),
      links: true,
    },
  ];
  const json = JSON.stringify(panels).replaceAll("<", "\\u003c");
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
 <title>对局审计</title><style>
 body{font:15px/1.65 system-ui;background:#f3f5f8;color:#132841;margin:4vw auto;width:min(94%,1200px)}
 small,a{color:#126862}h1{margin:.25em 0;font-size:2em}header,nav{display:flex;gap:10px;flex-wrap:wrap}
 article{background:white;flex:1;min-width:120px;padding:15px;border-radius:10px}b{display:block;font-size:1.65em}
 nav{margin-top:26px}button,input{font:inherit;color:inherit;border:1px solid #c8d3df;border-radius:7px;padding:7px 13px;background:white}
 button{cursor:pointer}button[aria-pressed=true]{background:#126862;color:white}input{max-width:90%}
 section{margin-top:10px;overflow:auto;max-height:64vh;background:white}table{border-collapse:collapse;width:100%;font-size:14px}
 th,td{border-bottom:1px solid #e5ebf2;padding:10px;text-align:left;vertical-align:top}th{white-space:nowrap;position:sticky;top:0;background:#dfebed}
 td{min-width:6em;max-width:30em;overflow-wrap:anywhere}p{color:#415975}output{margin:10px}</style>
 <small>GLADLOG&emsp;/&emsp;离线核查&emsp;·&emsp;${summary.snapshots ? "冻结产品输出" : "原始日志重建"}</small>
 <h1>对局审计</h1><header>${cells.map(([label, n]) => "<article>" + label + "<b>" + n + "</b></article>").join("")}</header>
 <nav></nav><p></p><input type="search" placeholder="筛选当前表" aria-label="筛选当前表"><output></output>
 <section><table><thead></thead><tbody></tbody></table></section>
 <a href="REPORT.md">统计口径</a>&emsp;<a href="mechanisms.json">机制证据</a>&emsp;<a href="summary.json">完整差异</a>&emsp;<a href="intake.json">待确认队列</a>
 <script>
 const panels=${json}, el=s=>document.querySelector(s),input=el("input");
 let index=0;
 function row(items,head,links){
 const tr=document.createElement("tr");
 items.forEach((text,i)=>{const cell=document.createElement(head?"th":"td");
 if(links&&i===items.length-1){const a=document.createElement("a");a.href=text;a.textContent="查看";cell.append(a)}
 else cell.textContent=text;tr.append(cell)});return tr}
 function render(){
 const p=panels[index],q=input.value.trim().toLowerCase();
 const rows=p.rows.filter(r=>r.join(" ").toLowerCase().includes(q));
 el("p").textContent=p.caption;el("output").textContent=rows.length+" / "+p.rows.length;
 el("thead").replaceChildren(row(p.head,true,false));el("tbody").replaceChildren(...rows.map(r=>row(r,false,p.links)));
 [...el("nav").children].forEach((b,i)=>b.setAttribute("aria-pressed",i===index));
 el("section").scrollTop=0}
 panels.forEach((p,i)=>{const b=document.createElement("button");b.textContent=p.title;b.onclick=()=>{index=i;input.value="";render()};el("nav").append(b)});
 input.oninput=render;render();
 </script></html>`;
}
