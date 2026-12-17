import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildRegressionLibrary,
  compareRegressions,
  type EvidenceRef,
  type HistoricalCheck,
  registerRegressionCandidates,
  type RegressionLibrary,
  renderRegressionReport,
  runRegressionLibrary,
  validateRegressionLibrary,
} from "../scripts/roundState/regressionLibrary";
import {
  authorityAtOffset,
  compareHistoricalWitness,
  matchWitness,
  replayCardCases,
} from "../scripts/roundState/regressionLibraryReplay";
import {
  compareHistoricalSpecialty, matchSpecialtyWitness,
  type SpecialtyWitness,
} from "../scripts/roundState/regressionLibrarySpecialty";

const reference: EvidenceRef = {
  kind: "snapshot",
  path: "/private/example",
  anchor: "31.23",
};
const dossier: RegressionLibrary = {
  schemaVersion: 1,
  roots: {
    historical: "/history",
    oldSnapshots: "/old",
    currentSnapshots: "/now",
  },
  cases: [
    {
      id: "history-001",
      sourceKey: "B:source",
      title: "旧案",
      state: "historical",
      evidence: [reference],
    },
  ],
};
const raw: HistoricalCheck = {
  type: "raw-reconcile",
  view: "s0/1-1-1.txt",
  round: 1,
  owner: "Recorder",
  archive: "/archive",
  startMs: 10_000,
  witness: { rule: "root", key: "actor|31.23|target", detail: "observed" },
  related: { rule: "fixed", key: "actor|spell" },
};
const historicalCase = { ...dossier.cases[0], automation: raw };
const draft = {
  sourceKey: "new:10",
  title: "新对局候选",
  evidence: [reference],
};

function temporary(run: (directory: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "gladlog-regression-"));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("真实缺陷回归注册", () => {
  it("按证据稳定去重，第一次登记始终待确认，确认后保留编号", () => {
    expect(() =>
      registerRegressionCandidates(dossier, [
        { ...draft, confirm: { automation: raw } },
      ]),
    ).toThrow("pending");
    const registered = registerRegressionCandidates(dossier, [draft, draft]);
    expect(dossier.cases).toHaveLength(1);
    expect(registered.cases[1]).toMatchObject({
      state: "pending",
      evidence: [reference],
    });
    const confirmed = registerRegressionCandidates(registered, [
      { ...draft, confirm: { automation: raw } },
    ]);
    expect(confirmed.cases[1]).toMatchObject({
      id: registered.cases[1].id,
      state: "confirmed",
      automation: raw,
    });
    expect(() =>
      registerRegressionCandidates(confirmed, [
        { ...draft, confirm: { automation: raw } },
      ]),
    ).toThrow("established");
  });

  it("拒绝重复索引和没有判据的已确认行", () => {
    expect(() =>
      validateRegressionLibrary({
        ...dossier,
        cases: [...dossier.cases, dossier.cases[0]],
      }),
    ).toThrow("duplicate");
    expect(() =>
      validateRegressionLibrary({
        ...dossier,
        cases: [{ ...dossier.cases[0], state: "confirmed" }],
      }),
    ).toThrow("Invalid");
  });

  it("只有档案索引和待核候选时都不计为执行成功", async () => {
    const library = registerRegressionCandidates(dossier, [draft]);
    const run = await runRegressionLibrary(library, { revision: "test" });
    expect(run.results.map((row) => row.status)).toEqual([
      "archived-only",
      "pending-confirmation",
    ]);
    expect(renderRegressionReport(library, run)).toContain("仅存档 1 条");
    await expect(
      runRegressionLibrary(dossier, { ids: ["typo"], revision: "test" }),
    ).rejects.toThrow("Unknown");
  });

  it("档案对齐以原始路径、回合、记录者和单一选定命中为准", () =>
    temporary((dir) => {
      const ctx = join(dir, "historical", "s0", "context");
      mkdirSync(ctx, { recursive: true });
      writeFileSync(join(ctx, "1-1-1.txt"), "/archive\nRecorder\nold output");
      writeFileSync(
        join(dir, "ledger.json"),
        JSON.stringify([["B", "source", raw.view, "audit", 10_000]]),
      );
      const witness = {
        id: 1,
        group: "B",
        key: "source",
        view: raw.view,
        topic: "定位真实回合",
        mode: "通用规则",
        old: [raw.witness],
        after: [],
        detail: "",
      };
      const links = join(dir, "links.json");
      writeFileSync(links, JSON.stringify([witness]));
      const registered = buildRegressionLibrary(dir, "/current", "/old", 1);
      expect(registered.cases).toHaveLength(3);
      expect(registered.cases[0].automation).toMatchObject({
        view: raw.view,
        owner: "Recorder",
        archive: "/archive",
        round: 1,
      });
      writeFileSync(
        links,
        JSON.stringify([{ ...witness, old: [raw.witness, raw.witness] }]),
      );
      expect(() => buildRegressionLibrary(dir, "/current", "/old", 1)).toThrow(
        "single historical",
      );
    }));
});

describe("真实证据比较", () => {
  it("专项不把同技能其他时刻、其他对象或全场检查数当同一断言校验通过", () => {
    const witness: SpecialtyWitness = { check: "contrast", kind: "exact", offMs: 1900,
      fact: "first-target#1900", detail: "expected positive" };
    const otherMoment = { ...witness, offMs: 1901 };
    const otherActor = { ...witness, fact: "another#1900" };
    expect(matchSpecialtyWitness([otherMoment, otherActor], witness)).toBeUndefined();
    expect(compareHistoricalSpecialty("test", witness, { checked: 1, hits: [witness] },
      { checked: 100, hits: [otherMoment] }, false)).toMatchObject({
      status: "witness-not-reproduced", current: { checked: 100, otherHits: 1 },
    });
    expect(compareHistoricalSpecialty("test", witness, { checked: 1, hits: [witness] },
      { checked: 1, hits: [witness] }, true)).toMatchObject({
      status: "present", before: { warning: true },
    });
  });

  it("同一局同规则但不同人物或时间不算命中，不能把不同判据当作复发", () => {
    const replay = {
      where: raw.view,
      round: "/archive#1",
      start: raw.startMs,
      counts: { root: 2 },
    };
    const otherHit = { ...raw.witness, key: "actor|31.25|target" };
    const relatedHit = {
      rule: "fixed",
      key: "actor|spell",
      detail: "observed",
    };
    expect(matchWitness([otherHit], raw.witness)).toBeUndefined();
    expect(
      compareHistoricalWitness(
        historicalCase,
        { ...replay, hits: [otherHit] },
        { ...replay, hits: [] },
      ).status,
    ).toBe("positive-control-missed");
    const actual = compareHistoricalWitness(
      historicalCase,
      { ...replay, hits: [raw.witness] },
      { ...replay, hits: [relatedHit, otherHit] },
    );
    expect(actual.status).toBe("witness-not-reproduced");
    expect(actual.current).toMatchObject({ related: relatedHit });
    expect(
      compareHistoricalWitness(
        historicalCase,
        { ...replay, hits: [raw.witness] },
        { ...replay, hits: [raw.witness] },
      ).status,
    ).toBe("present");
  });

  it("驱散身份取原始施法者与受者列，同一毫秒另一事件不能当作替代", () =>
    temporary((dir) => {
      const archive = join(dir, "raw.txt");
      const prefix = "previous line\n";
      const row =
        '12/14/2026 12:00:00.100  SPELL_DISPEL,Player-A,"A",0,0,Player-B,"B, Two",0,0,23,"Dispel",1,99,"Debuff",1,DEBUFF';
      writeFileSync(archive, prefix + row + "\n");
      const evidence = {
        view: "log",
        second: 12.1,
        archive,
        skillId: "99",
        target: "B, Two",
        recorderId: "Player-B",
        raw: [{ byteOffset: Buffer.byteLength(prefix), row }],
      };
      expect(authorityAtOffset(evidence)).toEqual({
        actorId: "Player-A",
        targetId: "Player-B",
      });
      expect(
        authorityAtOffset({ ...evidence, skillId: "100" }),
      ).toBeUndefined();
      expect(
        authorityAtOffset({ ...evidence, raw: [{ byteOffset: 0, row }] }),
      ).toBeUndefined();
    }));

  it("同步卡需要旧结构也证明持有人，修正人称后同一张卡继续计入对照", () =>
    temporary((dir) => {
      const old = join(dir, "old");
      const current = join(dir, "current");
      const positiveIndex = join(dir, "positive.json");
      mkdirSync(old);
      mkdirSync(current);
      const facts = {
        t: "57",
        durationS: "10",
        readyCds: "Arcane Surge (Mage's)",
      };
      const candidate = {
        id: "lock:57",
        type: "missed-sync-window",
        t: 57,
        unitNames: ["Enemy"],
        facts,
      };
      const row = {
        type: candidate.type,
        tS: candidate.t,
        isOwner: false,
        unitName: "Enemy",
        timed: true,
        seekNames: ["Enemy"],
        detail: "Arcane Surge(你的)",
        text: {
          kind: "candidate",
          facts: { ...facts, readyCds: "Arcane Surge (yours)" },
        },
      };
      const pythonStyle = {
        rows: [[row.type, row.tS, row.isOwner, row.detail]],
        input: { candidates: [candidate] },
      };
      writeFileSync(join(old, "view.json"), JSON.stringify(pythonStyle));
      writeFileSync(
        join(current, "view.json"),
        JSON.stringify({ candidates: [candidate], rows: [row] }),
      );
      writeFileSync(
        positiveIndex,
        JSON.stringify([
          {
            view: "view",
            anchor: 57,
            code: "sync-detail-labels-other-holder-as-yours",
            candidateId: candidate.id,
            evidence: {
              spell: "Arcane Surge",
              holder: "Mage",
              subject: "Enemy",
              rowDetail: row.detail,
              rowOwner: false,
            },
          },
        ]),
      );
      const cases = [
        {
          ...dossier.cases[0],
          state: "confirmed" as const,
          automation: {
            type: "sync-card" as const,
            positiveIndex,
            viewCount: 1,
          },
        },
      ];
      expect(replayCardCases(old, current, cases)[0]).toMatchObject({
        status: "present",
        before: { checked: 1, incorrect: 1 },
        current: { checked: 1, incorrect: 1 },
      });
      const fixed = {
        ...row,
        detail: "Arcane Surge(Mage 的)",
        text: { kind: "candidate", facts },
      };
      writeFileSync(
        join(current, "view.json"),
        JSON.stringify({ candidates: [candidate], rows: [fixed] }),
      );
      expect(replayCardCases(old, current, cases)[0]).toMatchObject({
        status: "cleared",
        current: { checked: 1, incorrect: 0 },
      });
      writeFileSync(
        join(old, "view.json"),
        JSON.stringify({ ...pythonStyle, input: { candidates: [] } }),
      );
      expect(replayCardCases(old, current, cases)[0]).toMatchObject({
        status: "positive-control-missed",
      });
    }));

  it("任何一边更换回放视角时拒绝把零报警当通过", () =>
    temporary((dir) => {
      const old = join(dir, "old");
      const current = join(dir, "current");
      mkdirSync(old);
      mkdirSync(current);
      writeFileSync(join(old, "view-1.json"), "{}");
      writeFileSync(join(current, "view-2.json"), "{}");
      const results = replayCardCases(old, current, [
        {
          ...dossier.cases[0],
          state: "confirmed",
          automation: {
            type: "sync-card",
            positiveIndex: "/unused",
            viewCount: 1,
          },
        },
      ]);
      expect(results[0]).toMatchObject({
        status: "unverified",
        note: expect.stringContaining("manifest"),
      });
    }));
});

it("逐个案件对账，不让总数相同掩盖新增命中", () => {
  const before = { revision: "old", worktreeDirty: false, currentSnapshots: "",
    results: [
      { id: "a", status: "cleared" as const },
      { id: "b", status: "present" as const },
      { id: "c", status: "evidence-limited" as const },
    ] };
  const [a,b,c] = before.results;
  const next = { ...before, revision: "new", results: [c, {...a, id:"b"}, {...b, id:"a"}] };
  expect(compareRegressions(before, next)).toMatchObject({
    changes: [{id:"b", after:"cleared"}, {id:"a", after:"present"}], limited:["c"],
  });
  expect(() => compareRegressions(before, {...next, results: [a,a,b]})).toThrow();
  expect(() => compareRegressions(before, {...next, results: [a,b]})).toThrow();
  expect(() => compareRegressions(before, {...next, results: [a,b,{...c, before: false}]})).toThrow();
});
