import { ensureAnalysisData } from "@gladlog/analysis";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { CombatUnitSpec, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import { makeUnit } from "../../analysis/test/ported/testHelpers";
import { areaReceipt } from "../scripts/roundState/actionAreaReceipt";
import { traceSummary, traceView } from "../scripts/roundState/mechanismReviewTrace";

beforeAll(async () => {
  await ensureAnalysisData();
});

const stamp = "11/30/2026 23:41:35.000-5";
const at = parseRawTimestamp(stamp)!;
const pick = { id1: 82065, id2: 103121, count: 1 };
const applied = LogEvent.SPELL_AURA_APPLIED;
const spent = LogEvent.SPELL_AURA_REMOVED;
const fresh = LogEvent.SPELL_AURA_REFRESH;
function fixture(id: string, opts: {
  traits?: typeof pick[];
  omit?: string;
  grant?: LogEvent;
  age?: number;
  grantSource?: string;
  spentOffset?: number;
  other?: string;
  duplicate?: boolean;
  spender?: string;
  main?: string;
  secondary?: string;
  source?: string;
  extra?: string;
  periodic?: string;
  event?: LogEvent;
  index?: number;
  after?: number;
  until?: number;
  batch?: string;
  tooMany?: boolean;
  includeSelf?: boolean;
  selectSelf?: boolean;
  prior?: boolean;
  channel?: boolean;
  swiftLag?: number;
  swiftLine?: number;
  spentLine?: number;
  atGrant?: boolean;
  omitTeam?: string;
} = {}) {
  const row = (spellId: string, destUnitId: string, event: LogEvent, lineIndex: number,
    offset = 0, srcUnitId = "caster") => ({
    srcUnitId, destUnitId, spellId, timestamp: at + offset, auraType: "BUFF",
    logLine: { lineIndex, event, timestamp: at + offset },
  });
  const grant = row("114108", "caster", opts.grant ?? applied, 1, -(opts.age ?? 1100), opts.grantSource);
  const batch = (who: string) => opts.batch === who
    ? Array.from({ length: 6 }, (_, i) => row(String(1000 + i), who, applied, 20 + i, opts.atGrant ? -1100 : 2)) : [];
  const site = (who: string) => ({
    id: who,
    auraEvents: [
      ...(opts.omit === who ? [] : [who === "main"
        ? row(id, who, applied, 14)
        : row(id, who, opts.event ?? applied, opts.index ?? 12, opts.after, opts.source)]),
      ...batch(who),
    ],
  }) as unknown as ICombatUnit;
  const selected = opts.selectSelf ? "caster" : "main";
  const caster = {
    ...makeUnit("caster"), spec: CombatUnitSpec.Druid_Restoration, info: { talents: opts.traits ?? [pick] },
    spellCastEvents: [
      ...(opts.omit === "swift" ? [] : [row("18562", "main", LogEvent.SPELL_CAST_SUCCESS,
        opts.swiftLine ?? 0, -(opts.age ?? 1100) - (opts.swiftLag ?? 95))]),
      ...(opts.channel ? [row("391528", "main", LogEvent.SPELL_CAST_SUCCESS, 4, -700)] : []),
      ...(opts.prior ? [row("8936", "main", LogEvent.SPELL_CAST_SUCCESS, 2, -500)] : []),
      row(id, selected, LogEvent.SPELL_CAST_SUCCESS, 10),
      ...(opts.other ? [row(opts.other, "another", LogEvent.SPELL_CAST_SUCCESS, 15)] : []),
    ],
    auraEvents: [
      ...(opts.omit === "grant" ? [] : [grant]),
      ...(opts.duplicate ? [row("114108", "caster", fresh, 6, -1)] : []),
      ...(opts.omit === "spent" ? [] : [
        row("114108", "caster", spent, opts.spentLine ?? 8, opts.spentOffset, opts.spender),
      ]),
      ...(opts.extra ? [row(opts.extra, "caster", spent, 9)] : []),
      ...(opts.includeSelf ? [row(id, "caster", applied, 16)] : []),
      ...batch("caster"),
    ],
    healOut: ["main", "ally", ...(opts.includeSelf ? ["caster"] : [])].filter((w) => opts.omit !== "heal-" + w).map((w, i) =>
      row(id, w, opts.periodic === w ? LogEvent.SPELL_PERIODIC_HEAL : LogEvent.SPELL_HEAL, 11 + 2 * i)),
  } as unknown as ICombatUnit;
  const press = {
    actorId: "caster", spellId: id, atMs: at, line: 10, selectedTargetId: opts.main ?? selected,
  };
  const ally = site(opts.secondary ?? "ally");
  const team = [caster, ally, site("main"), ...(opts.tooMany ? [site("third"), site("fourth")] : [])]
    .filter((u) => opts.omitTeam !== "all" && u.id !== opts.omitTeam);
  const until = at + (opts.until ?? 101);
  return { caster, ally, press, team, until, receipt: areaReceipt(id, caster, ally, [press], until, team) };
}

function delivery(...args: Parameters<typeof fixture>) {
  return fixture(...args).receipt;
}

describe.each(["774", "8936"])("Power of the Archdruid %s", (id) => {
  it("binds a second application to a fresh Soul of the Forest spend", () => {
    expect(delivery(id)).toEqual({
      pressLine: 10, line: 12, atMs: at, spellId: id, event: "SPELL_AURA_APPLIED",
    });
    expect(delivery(id, { swiftLag: 200 })?.atMs).toBe(at);
    expect(delivery(id, { after: 100 })?.atMs).toBe(at + 100);
  });
  it("allows exactly three recipients, including a self-selected primary", () => {
    for (const selectSelf of [false, true]) {
      const { press, receipt } = fixture(id, { includeSelf: true, selectSelf });
      expect(press.selectedTargetId).toBe(selectSelf ? "caster" : "main");
      expect(receipt).toMatchObject({ pressLine: 10, line: 12, spellId: id });
    }
    expect(delivery(id, { selectSelf: true })).toBeUndefined();
    expect(delivery(id, { main: "caster", includeSelf: true })).toBeUndefined();
  });
  it("rebuilds the binding from either side and rejects an altered receipt or opposing caster", () => {
    const { press, team, until, receipt } = fixture(id);
    const evidence = { level: "observed", reason: "logged", source: "spell-cast-success", refs: ["L10"] };
    const rawLines = Array<string>(15).fill(stamp + "  SPELL_CAST_FAILED");
    rawLines[10] = stamp + '  SPELL_CAST_SUCCESS,caster,"Druid",0,0,main,"Main",0,0,' + id + ',"Heal",8';
    rawLines[12] = stamp + '  SPELL_AURA_APPLIED,caster,"Druid",0,0,ally,"Ally",0,0,' + id + ',"Heal",8,BUFF';
    const units = Object.fromEntries(team.map((u) => [u.id, u]));
    const option = {
      actorId: "caster", targetId: "ally", spellId: id, kind: "heal", status: "observed",
      snapshotMs: null, constraints: [], firstEvidenceMs: at, firstObservedMs: at, evidence,
      areaReceipt: receipt,
    };
    const view = {
      start: at - 2000, key: "test", identity: "test", owner: "caster",
      samples: [], observations: [], findings: [],
      alternatives: {
        startMs: at - 2000, endMs: until, windows: [{
          fromMs: at, anchorMs: at, toMs: until, cause: "crisis", targetId: "ally",
          evidence: { refs: [] }, actual: [{ ...press, evidence }], options: [option],
        }],
      },
    } as unknown as Parameters<typeof traceView>[0];
    function run(friends: ICombatUnit[], enemies: ICombatUnit[]) {
      const summary = traceSummary();
      const round = { rawLines, units, end: until, teams: { friends, enemies } };
      traceView(view, round, summary);
      return summary;
    }
    for (const summary of [run(team, []), run([], team)]) {
      expect(summary.failures).toEqual({});
      expect(summary.counts.areaReceipts).toBe(1);
    }
    expect(run([units.caster!], [units.main!, units.ally!]).failures["area-binding"]).toBe(1);
    option.areaReceipt = { ...receipt!, line: 13 };
    expect(run(team, []).failures["area-binding"]).toBe(1);
  });
  it("requires the purchased passive and unambiguous consumption", () => {
    for (const opts of [
      { traits: [] }, { traits: [pick, pick] }, { traits: [{ ...pick, count: 0 }] },
      { traits: [{ ...pick, id2: 0 }] }, { omit: "grant" }, { omit: "spent" },
      { grant: fresh }, { age: 100 }, { age: 14900 }, { grantSource: "other" },
      { spentOffset: -1 }, { spender: "other" }, { duplicate: true },
      { omit: "swift" }, { swiftLag: 201 }, { swiftLag: -1 }, { other: "33891" },
      { other: "117679" }, { extra: "117679" }, { extra: "33891" }, { other: "203651" },
      { channel: true }, { extra: "1301989" }, { other: id }, { other: "155777" }, { other: "391528" },
    ]) expect(delivery(id, opts)).toBeUndefined();
  });
  it("rejects wrong targets, re-statements, refreshes and out-of-window evidence", () => {
    for (const opts of [
      { omitTeam: "all" }, { omitTeam: "caster" }, { omitTeam: "ally" }, { omitTeam: "main" },
      { spentLine: 10 }, { spentLine: 11 }, { swiftLag: 0, swiftLine: 2 },
      { batch: "caster", atGrant: true },
      { prior: true }, { tooMany: true }, { main: "missing" }, { secondary: "main" }, { secondary: "caster" },
      { source: "other" }, { index: 14 }, { index: 9 }, { after: -1 }, { after: 101 },
      { after: 100, until: 100 }, { event: fresh }, { omit: "main" }, { omit: "ally" },
      { batch: "main" }, { batch: "ally" }, { batch: "caster" },
    ]) expect(delivery(id, opts)).toBeUndefined();
  });
});

it("requires a direct Regrowth heal on both recipients", () => {
  for (const who of ["ally", "main"]) {
    expect(delivery("8936", { periodic: who })).toBeUndefined();
    expect(delivery("8936", { omit: "heal-" + who })).toBeUndefined();
  }
});
