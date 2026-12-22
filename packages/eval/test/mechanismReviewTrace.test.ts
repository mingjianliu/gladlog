import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { describe, expect, it } from "vitest";

import {
  makeAdvancedAction,
  makeUnit,
} from "../../analysis/test/ported/testHelpers";
import {
  lineIndex,
  mergeTrace,
  traceSummary,
  traceView,
} from "../scripts/roundState/mechanismReviewTrace";

const actor = "Player-1-00000001";
const date = (n: number) =>
  "11/30/2026 23:41:35." + String(n).padStart(3, "0") + "-5";
const t = parseRawTimestamp(date(0))!;
const cast = (n: number, spell: string) =>
  date(n) +
  "  SPELL_CAST_SUCCESS," +
  actor +
  ',"A, B",0,0,' +
  actor +
  ',"A, B",0,0,' +
  spell +
  ',"Heal",2';

function fixture() {
  const rawLines = [
    date(0) + "  ARENA_MATCH_START,1,42,3v3,0",
    date(0) + "  COMBATANT_INFO," + actor + ",0",
    cast(1, "2061"),
    cast(2, "17"),
    cast(3, "2061"),
  ];
  const unit = makeUnit(actor, {
    advancedActions: [makeAdvancedAction(t + 1, 10, 4)],
  });
  unit.advancedActions[0].logLine.lineIndex = 2;
  const round = {
    rawLines, end: t + 10, units: { [actor]: unit },
    teams: { friends: [unit], enemies: [] },
  };
  const stamp = actor + "@" + (t + 2);
  const constraints = [
    {
      key: "life",
      state: "supported",
      reason: "alive",
      refs: [stamp + "/2061", stamp, "L2", "L2"],
    },
    {
      key: "cooldown",
      state: "supported",
      reason: "opening",
      refs: ["arena-relative-line:1", "roster-relative-line:2"],
    },
  ];
  const press = {
    actorId: actor,
    selectedTargetId: actor,
    spellId: "2061",
    atMs: t + 3,
    line: 4,
    evidence: {
      level: "observed",
      source: "spell-cast-success",
      refs: ["L4"],
      reason: "logged",
    },
  };
  const option = {
    actorId: actor,
    targetId: actor,
    kind: "heal",
    spellId: "2061",
    snapshotMs: t + 2,
    status: "observed",
    firstObservedMs: t + 3,
    firstEvidenceMs: t + 2,
    constraints,
    evidence: press.evidence,
  };
  const interval = {
    fromLine: 2,
    toLine: 4,
    fromMs: 1,
    toMs: 3,
    actor,
    spell: "2061",
    name: "Flash Heal",
    archive: "test",
    round: "test#1",
    ref: "test#1|" + actor + "|2061|1-3ms",
    reason: "example",
    features: ["cast:17@2ms:L3"],
  };
  const view = {
    owner: actor,
    start: t,
    identity: "example",
    key: "example",
    round: 1,
    samples: [],
    findings: [],
    observations: [interval],
    alternatives: {
      startMs: t,
      endMs: t + 10,
      windows: [
        {
          fromMs: t,
          toMs: t + 5,
          anchorMs: t + 2,
          cause: "crisis",
          targetId: actor,
          evidence: { refs: [stamp] },
          actual: [press],
          options: [option],
        },
      ],
    },
  } as unknown as Parameters<typeof traceView>[0];
  const summary = traceSummary();
  const run = (spell = "2061") =>
    traceView(view, round, summary, { start: t, spell, anchor: 2 });
  return { rawLines, press, option, interval, constraints, summary, run, view };
}

describe("audit evidence references", () => {
  it("resolves the two line conventions and separates observation from the modeled time", () => {
    expect(lineIndex("L0")).toBe(0);
    expect(lineIndex("arena-relative-line:1")).toBe(0);
    expect(lineIndex("timer:3")).toBeUndefined();
    const { run, summary } = fixture();
    expect(run()).toMatchObject([
      {
        type: "action",
        snapshotOffset: 2,
        observed: { line: 4, at: t + 3, actor },
        constraints: [
          { rows: [{ line: 2 }] },
          { rows: [{ line: 0 }, { line: 1 }] },
        ],
      },
      {
        type: "interval",
        from: { line: 2 },
        to: { line: 4 },
        events: [{ line: 3 }],
      },
    ]);
    expect(summary.failures).toEqual({});
    expect(run("999")).toEqual([]);
  });

  it("binds opposing roster evidence to a distinct actor and opposite side", () => {
    for (const [id, side, valid] of [
      ["Player-E", "1", true], ["Player-E", "0", false],
      ["Player-E", "2", false], ["Player-F", "1", false],
    ] as const) {
      const f = fixture();
      f.rawLines.push(date(0) + "  COMBATANT_INFO," + id + "," + side);
      f.constraints[1].refs.push("opponent-relative-line:6:Player-E");
      f.run();
      expect(f.summary.failures["opponent-line"] ?? 0).toBe(valid ? 0 : 1);
    }
  });

  it("binds a follow-up roster row to its own ally, actor and side", () => {
    for (const [id, side, target, valid] of [
      ["Ally", "0", "Ally", true], ["Ally", "1", "Ally", false],
      ["Other", "0", "Ally", false], ["Ally", "0", "Other", false],
    ] as const) {
      const f = fixture();
      f.rawLines.push(date(0) + "  COMBATANT_INFO," + id + "," + side);
      const w = f.view.alternatives!.windows[0]!;
      w.chains = [{
        actorId: actor, breakId: "336126", atMs: t + 1, removed: ["853"],
        observedDelayMs: null, step: { targetId: target, spellId: "17",
          refs: ["roster-relative-line:2", "ally-relative-line:6:Ally"],
          openInputs: [], delaysMs: [0] },
      }];
      f.run();
      expect(f.summary.failures["ally-line"] ?? 0).toBe(valid ? 0 : 1);
    }
  });

  it("checks a non-target teammate by roster identity and side", () => {
    for (const [id, side, cited, valid] of [
      ["Third", "0", "6:Third", true],
      ["Third", "1", "6:Third", false],
      ["Other", "0", "6:Third", false],
      [actor, "0", "6:" + actor, false],
      ["Third", "0", "6:Third:extra", false],
    ] as const) {
      const f = fixture();
      f.rawLines.push(date(0) + "  COMBATANT_INFO," + id + "," + side);
      f.constraints[1].refs.push("teammate-relative-line:" + cited);
      f.run();
      expect(f.summary.failures["teammate-line"] ?? 0).toBe(valid ? 0 : 1);
    }
  });

  it.each([["spiral", "375253"], ["concentration", "317920"]])(
    "checks the %s provider against the roster and the actual grant",
    (role, spell) => {
      for (const [side, id, src, dst, aura, cited, valid] of [
        ["0", "Third", "Third", actor, spell, true, true],
        ["1", "Third", "Third", actor, spell, true, false],
        ["0", "Other", "Third", actor, spell, true, false],
        ["0", "Third", "Other", actor, spell, true, false],
        ["0", "Third", "Third", "Other", spell, true, false],
        ["0", "Third", "Third", actor, "17", true, false],
        ["0", "Third", "Third", actor, spell, false, false],
      ] as const) {
        const f = fixture();
        f.rawLines.push(date(0) + "  COMBATANT_INFO," + id + "," + side,
          date(1) + "  SPELL_AURA_APPLIED," + src + ',A,0,0,' + dst + ',B,0,0,' + aura + ',Grant,2,BUFF');
        f.constraints[1].refs.push(role + "-relative-line:6:Third");
        if (cited) f.constraints[1].refs.push("L6");
        f.run();
        expect(f.summary.failures["provider-line"] ?? 0).toBe(valid ? 0 : 1);
      }
    },
  );

  it("checks an additional same-side source without changing the recipient", () => {
    for (const [id, side, valid] of [
      ["Other", "0", true], ["Other", "1", false], ["Unknown", "0", false],
    ] as const) {
      const f = fixture();
      f.rawLines.push(date(0) + "  COMBATANT_INFO," + id + "," + side);
      f.constraints[1].refs.push("teammate-relative-line:6:Other");
      f.run();
      expect(f.summary.failures["teammate-line"] ?? 0).toBe(valid ? 0 : 1);
    }
  });

  const mutations: [string, (f: ReturnType<typeof fixture>) => void][] = [
    [
      "press-mismatch",
      (f) => {
        f.rawLines[4] = cast(3, "17");
      },
    ],
    [
      "mechanism-press",
      (f) => {
        f.interval.toLine = 2;
      },
    ],
    [
      "feature-origin",
      (f) => {
        f.interval.features = ["cast:17@2ms:L2"];
      },
    ],
    [
      "mechanism-clock",
      (f) => {
        f.interval.toMs = 1;
      },
    ],
    [
      "action-clock",
      (f) => {
        f.option.firstObservedMs = t + 2;
      },
    ],
    [
      "action-state",
      (f) => {
        f.option.status = "conditional";
      },
    ],
    [
      "action-lethal",
      (f) => {
        Object.assign(f.option, { firstLethal: { atMs: t + 2, line: 2 } });
      },
    ],
    [
      "action-life",
      (f) => {
        f.constraints[0].refs.pop();
      },
    ],
    [
      "roster-line",
      (f) => {
        f.constraints[1].refs = ["roster-relative-line:1"];
      },
    ],
    [
      "invalid-line",
      (f) => {
        f.constraints[1].refs = ["L55"];
      },
    ],
    [
      "future-line",
      (f) => {
        f.constraints[1].refs = ["L4"];
      },
    ],
    [
      "radiance-pair",
      (f) => {
        f.constraints[1].refs = ["free-pair:2/3"];
      },
    ],
  ];
  it.each(mutations)(
    "rejects %s inside an otherwise readable cache",
    (code, mutate) => {
      const f = fixture();
      mutate(f);
      f.run();
      expect(f.summary.failures[code]).toBeGreaterThan(0);
    },
  );

  it("does not accept duplicated, missing or stale worker results", () => {
    const index = {
      run: "a",
      version: "v",
      views: [{}, {}],
      sources: [{ hash: "s" }, { hash: "t" }],
      stats: { windows: 2, options: { observed: 2 } },
    } as unknown as Parameters<typeof mergeTrace>[0];
    const parts = [0, 1].map((part) => ({
      ...traceSummary(),
      run: "a",
      version: "v",
      scope: { part, total: 2 },
      counts: { archives: 1, views: 1, windows: 1 },
      statuses: { observed: 1 },
    })) as unknown as Parameters<typeof mergeTrace>[1];
    expect(mergeTrace(index, parts).counts.views).toEqual(2);
    expect(() => mergeTrace(index, [parts[0], parts[0]])).toThrow();
    expect(() => mergeTrace(index, [parts[0]])).toThrow();
    parts[1].run = "b";
    expect(() => mergeTrace(index, parts)).toThrow();
  });
});
