import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkPairedReplay } from "../scripts/pairedReplayRegression";

const identity = {
  tag: "example-r1",
  roundStartMs: 1790000000000,
  owner: "Example-Realm",
};
const replayRecord = {
  tag: identity.tag,
  origin: identity.roundStartMs,
  current: identity.roundStartMs,
  owner: identity.owner,
  candidates: 1,
};
const candidate = { type: "fact", evidence: { spellId: 10, rows: [1, 2] } };
const checks = [
  { id: "remove", text: "incorrect fact", before: 1, after: 0 },
  { id: "retain", text: "witnessed action", before: 1, after: 1 },
  {
    id: "retain-candidate",
    candidate: { evidence: { spellId: 10 } },
    before: 1,
    after: 1,
  },
];

let temp: string;
let manifest: string;
const sidePath = (side: string) => join(temp, side);
const logPath = (side: string) => join(sidePath(side), "run.log");
const artifact = (side: string, ext: string) =>
  join(sidePath(side), "historical-current", `${identity.tag}.${ext}`);
const audit = () => checkPairedReplay(manifest, sidePath("before"), sidePath("after"));
const setManifest = (input: unknown = checks) => writeFileSync(
  manifest,
  JSON.stringify({ version: 1, cases: [{ ...identity, checks: input }] }),
);

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "paired-replay-"));
  manifest = join(temp, "cases.json");
  setManifest();
  for (const side of ["before", "after"]) {
    mkdirSync(join(sidePath(side), "historical-current"), { recursive: true });
    writeFileSync(logPath(side), `${JSON.stringify(replayRecord)}\n`);
    writeFileSync(artifact(side, "json"), JSON.stringify([candidate]));
    writeFileSync(
      artifact(side, "txt"),
      side === "before"
        ? "incorrect fact; incorrect fact\r\nwitnessed action\r\n"
        : "witnessed action\n",
    );
  }
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

describe("离线配对回归", () => {
  it.skipIf(process.platform === "win32")("通过符号链接启动也必须执行回归检查", () => {
    const link = join(temp, "linked.ts");
    symlinkSync(
      fileURLToPath(new URL("../scripts/pairedReplayRegression.ts", import.meta.url)),
      link,
    );
    const result = spawnSync(process.execPath, [
      "--import", "tsx", link,
      "--manifest", manifest, "--before", sidePath("before"), "--after", sidePath("after"),
    ], { encoding: "utf8", timeout: 20_000 });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('"checks":3,"failed":0');
  }, 25_000);

  it("逐行计数并检查误报消失及有效事实和候选保留", () => {
    expect(audit().map(({ id, before, after, pass }) => [id, before, after, pass]))
      .toEqual([
        ["remove", 1, 0, true],
        ["retain", 1, 1, true],
        ["retain-candidate", 1, 1, true],
      ]);
  });

  it("保留项缺失、基线已变和数组顺序变化都计为失败", () => {
    writeFileSync(artifact("before", "txt"), "witnessed action\n");
    writeFileSync(artifact("after", "txt"), "different action\n");
    setManifest([
      ...checks,
      { id: "ordered-evidence", candidate: { evidence: { rows: [1, 2] } }, before: 1, after: 1 },
    ]);
    writeFileSync(
      artifact("after", "json"),
      JSON.stringify([{ ...candidate, evidence: { ...candidate.evidence, rows: [2, 1] } }]),
    );
    expect(audit().filter((row) => !row.pass).map((row) => row.id))
      .toEqual(["remove", "retain", "ordered-evidence"]);
  });

  it.each([
    ["origin drift", { origin: replayRecord.origin + 1 }, "Identity drift"],
    ["current drift", { current: replayRecord.current + 1 }, "Identity drift"],
    ["owner drift", { owner: "SomeoneElse-Realm" }, "Identity drift"],
    ["missing tag", { tag: "different-r1" }, "Missing after replay"],
    ["declared count drift", { candidates: 0 }, "Candidate count drift"],
  ])("拒绝输入漂移（%s）", (_label, patch, message) => {
    writeFileSync(logPath("after"), JSON.stringify({ ...replayRecord, ...patch }));
    expect(audit).toThrow(message);
  });

  it("拒绝重复回合、损坏候选及缺失提示词", () => {
    const row = JSON.stringify(replayRecord);
    writeFileSync(logPath("after"), `${row}\n${row}\n`);
    expect(audit).toThrow("Duplicate after tag");
    writeFileSync(logPath("after"), row);
    writeFileSync(artifact("after", "json"), JSON.stringify([42]));
    expect(audit).toThrow("Invalid after candidate array");
    writeFileSync(artifact("after", "json"), JSON.stringify([candidate]));
    rmSync(artifact("after", "txt"));
    expect(audit).toThrow("ENOENT");
  });

  it("空候选对象显式校验总量，也能发现已有选择器未覆盖的新增候选", () => {
    setManifest([...checks, { id: "all-candidates", candidate: {}, before: 1, after: 1 }]);
    writeFileSync(artifact("after", "json"), JSON.stringify([candidate, { type: "extra" }]));
    writeFileSync(logPath("after"), JSON.stringify({ ...replayRecord, candidates: 2 }));
    expect(audit().filter((row) => !row.pass)).toMatchObject([
      { id: "all-candidates", before: 1, after: 2 },
    ]);
  });

  it("拒绝空选择器和重复检查编号", () => {
    setManifest([{ ...checks[0], text: "", candidate: {} }]);
    expect(audit).toThrow("requires exactly one");
    setManifest([checks[0], checks[0]]);
    expect(audit).toThrow("Duplicate check id");
  });
});
