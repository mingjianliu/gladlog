// @vitest-environment jsdom
/**
 * Pipeline T507 (user rulings R125 / R131 and 2026-12-03 「全列，截止后的
 * 标一下」): every logged death keeps its card; a death after the analysed
 * end of the round — the first death that was not traded — is marked as
 * outside the AI analysis span and carries no conclusions.
 */
import * as analysis from "@gladlog/analysis";
import { render, screen } from "@testing-library/react";
import { vi } from "vitest";

import { CCChainPanel } from "../src/renderer/src/report/components/CCChainPanel";
import { DeathRecapCard } from "../src/renderer/src/report/components/DeathRecapCard";
import { DispelDashboard } from "../src/renderer/src/report/components/DispelDashboard";
import { KickDashboard } from "../src/renderer/src/report/components/KickDashboard";
import { ReplayView } from "../src/renderer/src/report/components/ReplayView";
import { Timeline } from "../src/renderer/src/report/components/Timeline";
import { analysedSpan } from "../src/renderer/src/report/derive/analysedSpan";
import { deriveCCChainDash } from "../src/renderer/src/report/derive/ccChainDash";
import { deriveDeathRecaps } from "../src/renderer/src/report/derive/deathRecap";
import { deriveDispelDash } from "../src/renderer/src/report/derive/dispelDash";
import { deriveKeyMoments } from "../src/renderer/src/report/derive/keyMoments";
import { deriveKickDash } from "../src/renderer/src/report/derive/kickDash";
import { deriveMistakesUncached } from "../src/renderer/src/report/derive/mistakes";
import { derivePressureLanes } from "../src/renderer/src/report/derive/pressureLanes";
import { deriveStatsTable } from "../src/renderer/src/report/derive/statsTable";
import { deriveTimeline } from "../src/renderer/src/report/derive/timeline";
import type { ReportSource } from "../src/renderer/src/report/derive/types";
import { translate } from "../src/shared/i18n";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const base = loadRealMatchFixture() as unknown as ReportSource;

/** Two same-team player deaths: one at 40 s into the round, one at 70 s. */
function withTwoDeaths() {
  const m = JSON.parse(JSON.stringify(base)) as typeof base;
  const players = Object.values(m.units).filter(
    (u) => u.kind === "Player",
  ) as unknown as Array<{
    id: string;
    name: string;
    reaction?: unknown;
    deaths: Array<Record<string, unknown>>;
  }>;
  const [first, ...rest] = players;
  const second = rest.find((p) => p.reaction === first!.reaction)!;
  const die = (u: typeof second, s: number) =>
    u.deaths.push({
      timestamp: m.startTime + s * 1000,
      eventName: "UNIT_DIED",
      spellId: 0,
      spellName: "",
      srcId: "",
      srcName: "",
      destId: u.id,
      destName: u.name,
      unconscious: false,
    });
  die(first!, 40);
  die(second, 70);
  return m;
}

describe("死亡回顾卡:分析结束点之后的死亡照列、加标注、不下结论(T507)", () => {
  const m = withTwoDeaths();

  it("the analysed span ends at the first, untraded death", () => {
    const span = analysedSpan(m);
    expect(span?.why).toBe("death");
    expect(span?.endS).toBeCloseTo(40, 3);
    expect(span!.loggedEndS).toBeGreaterThan(70);
    // a round read to its logged end has no span to mark
    expect(analysedSpan(base)).toBe(undefined);
  });

  it("both deaths are listed; only the later one is marked and has no conclusions", () => {
    const recaps = deriveDeathRecaps(m);
    expect(recaps.map((r) => Math.round(r.deathS))).toEqual([40, 70]);
    expect(recaps[0]!.afterAnalysedEnd).toBe(undefined);
    expect(recaps[1]!.afterAnalysedEnd).toBe(true);
    expect(recaps[1]!.availableImmunities).toEqual([]);
    expect(recaps[1]!.missedExternals).toEqual([]);
    expect(recaps[1]!.counterfactuals).toEqual([]);
  });

  it("shuffle keeps logged deaths and marks the span outside first death across views", () => {
    const shuffle = { ...withTwoDeaths(), bracket: "Rated Solo Shuffle" };
    expect(analysedSpan(shuffle)).toMatchObject({ endS: 40, why: "death" });
    const recaps = deriveDeathRecaps(shuffle);
    expect(recaps.map((r) => !!r.afterAnalysedEnd)).toEqual([false, true]);
    const timeline = deriveTimeline(shuffle);
    expect(timeline.end).toBe(shuffle.endTime);
    expect(timeline.analysedEnd).toBe(shuffle.startTime + 40_000);
    expect(timeline.deaths.map((r) => !!r.afterAnalysedEnd)).toEqual([
      false,
      true,
    ]);
    render(<Timeline data={timeline} />);
    expect(screen.getByTestId("timeline-analysed-end")).toBeTruthy();

    const inside = render(<ReplayView source={shuffle} />);
    expect(screen.queryByTestId("replay-after-analysed-end")).toBeNull();
    inside.rerender(
      <ReplayView
        source={shuffle}
        seekReq={{ tMs: shuffle.startTime + 70_000, unitNames: [], nonce: 1 }}
      />,
    );
    expect(screen.getByTestId("replay-after-analysed-end")).toBeTruthy();
    expect(screen.getByTestId<HTMLButtonElement>("moment-dive").disabled).toBe(
      true,
    );
    expect(screen.getAllByTestId("replay-deathmark")).toHaveLength(2);
  });

  it("the recap keeps log order in the death millisecond and drops proven post-death rows", () => {
    const source = withTwoDeaths();
    const victim = Object.values(source.units).find(
      (u) =>
        u.kind === "Player" &&
        u.deaths[0]?.timestamp === source.startTime + 40_000,
    )!;
    const death = victim.deaths[0]!;
    death.lineIndex = 103;
    const hit = victim.damageIn[0]!;
    victim.damageIn.push(
      { ...hit, timestamp: death.timestamp, lineIndex: 104, spellId: 333 },
      { ...hit, timestamp: death.timestamp, lineIndex: 102, spellId: 222 },
    );
    (victim.healIn ??= []).push({
      ...hit,
      eventName: "SPELL_HEAL",
      amount: 100,
      effectiveAmount: 100,
      timestamp: death.timestamp,
      lineIndex: 101,
      spellId: 111,
    });
    const recap = deriveDeathRecaps(source).find(
      (r) => r.unitId === victim.id,
    )!;
    expect(
      recap.events.filter((e) => e.tS === recap.deathS).map((e) => e.spellId),
    ).toEqual(["111", "222"]);
  });

  it("the independent kick mistake lane uses raw and stays inside the playable span", () => {
    const source = { ...withTwoDeaths(), bracket: "Rated Solo Shuffle" };
    const raw: analysis.RawStreams = {
      available: true,
      castFailed: [],
      manaSamples: [],
    };
    const spy = vi.spyOn(analysis, "analyzeKickAudit").mockReturnValue([
      {
        result: "missed",
        atSeconds: 35,
        kickSpellName: "Test",
        kickSpellId: "1",
      },
      {
        result: "missed",
        atSeconds: 55,
        kickSpellName: "Test",
        kickSpellId: "1",
      },
    ]);
    try {
      const kicks = deriveMistakesUncached(source, undefined, "zh", raw).filter(
        (row) => row.type === "missed-kick",
      );
      expect(kicks.length).toBeGreaterThan(0);
      expect([...new Set(kicks.map((k) => k.tS))]).toEqual([35]);
      expect(spy.mock.calls.some(([, , , received]) => received === raw)).toBe(
        true,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("the card of the later death shows the marker; the first does not", () => {
    const recaps = deriveDeathRecaps(m);
    const { unmount } = render(
      <DeathRecapCard recap={recaps[1]!} onClose={() => {}} />,
    );
    expect(screen.getByTestId("death-recap-outside")).toBeTruthy();
    unmount();
    render(<DeathRecapCard recap={recaps[0]!} onClose={() => {}} />);
    expect(screen.queryByTestId("death-recap-outside")).toBeNull();
  });

  // user ruling R137: a rate is over the analysed span, counts list all
  it("the stats table's CC share is the share of the analysed 40 s; its counts stay the logged round's", () => {
    const full = deriveStatsTable(m);
    const first40 = deriveStatsTable(m, { fromS: 0, toS: 40 });
    const logged = deriveStatsTable(base);
    expect(full.length).toBeGreaterThan(0);
    for (const row of full) {
      const w = first40.find((r) => r.unitId === row.unitId)!;
      const l = logged.find((r) => r.unitId === row.unitId)!;
      expect(row.ccTakenPct, row.name).toBe(w.ccTakenPct);
      // every logged kick / dispel / CC second is still counted
      expect(row.kicksCast, row.name).toBe(l.kicksCast);
      expect(row.ccTakenS, row.name).toBe(l.ccTakenS);
    }
  });

  // R137: event cards list every logged entry and mark those after the cut
  it("key moments after the analysed end are all still listed, and marked", () => {
    const cut = deriveKeyMoments(m);
    const logged = deriveKeyMoments(base);
    // the same moments as the round read to its end, plus the two deaths
    expect(cut.filter((k) => k.kind !== "death").length).toBe(
      logged.filter((k) => k.kind !== "death").length,
    );
    expect(cut.some((k) => k.t > 40)).toBe(true);
    for (const k of cut)
      expect(k.afterAnalysedEnd, `${k.kind} @ ${k.t}`).toBe(
        k.t > 40 ? true : undefined,
      );
    expect(logged.every((k) => k.afterAnalysedEnd === undefined)).toBe(true);
  });

  it("dispel entries after the analysed end are listed and marked", () => {
    const dash = deriveDispelDash(m);
    const all = [
      ...dash.rows.flatMap((r) => r.events),
      ...dash.missedPurges,
      ...dash.missedCleanses,
    ];
    for (const i of all)
      expect(i.afterAnalysedEnd, `${i.label} @ ${i.tS}`).toBe(
        i.tS > 40 ? true : undefined,
      );
    const loggedDash = deriveDispelDash(base);
    expect(dash.rows.flatMap((r) => r.events).length).toBe(
      loggedDash.rows.flatMap((r) => r.events).length,
    );
  });

  it("kick entries, CC-chain applications and pressure bands carry the analysed end", () => {
    for (const r of deriveKickDash(m)) expect(r.analysedEndS).toBeCloseTo(40);
    for (const r of deriveKickDash(base))
      expect(r.analysedEndS).toBe(undefined);
    for (const r of deriveCCChainDash(m).rows)
      expect(r.analysedEndS).toBeCloseTo(40);
    const lanes = derivePressureLanes(m);
    expect(lanes.spikes.length + lanes.exposures.length).toBeGreaterThan(0);
    for (const b of lanes.spikes)
      expect(b.afterAnalysedEnd).toBe(b.fromS > 40 ? true : undefined);
    for (const e of lanes.exposures)
      expect(e.afterAnalysedEnd).toBe(e.tS > 40 ? true : undefined);
  });

  it("压力泳道保留分析结束后的暴露，只有结束后的标记带提示", () => {
    const source = withTwoDeaths();
    // Pin what the lane does with a logged exposure on each side of its cut.
    // Pressure-lane parity tests cover the exposure producer separately.
    const computeExposures = vi.spyOn(analysis, "computeHealerExposureEvents");
    computeExposures.mockReturnValueOnce(
      [35, 45].map((atSeconds) => ({
        atSeconds,
        burstDangerLabel: "High",
        trinketState: "available",
        trinketAvailableAtSeconds: null,
        threats: [],
        exposureLabel: "Exposed",
      })),
    );
    try {
      const pressure = derivePressureLanes(source);
      expect(computeExposures.mock.calls[0]?.[0].endTime).toBe(source.endTime);
      render(<Timeline data={deriveTimeline(source)} pressure={pressure} />);
      const marks = screen.getAllByTestId("pressure-exposure");
      const tag = translate("zh", "report.outsideSpan.tag");
      expect(marks).toHaveLength(2);
      expect(marks[0]!.textContent).not.toContain(tag);
      expect(marks[1]!.textContent).toContain(tag);
    } finally {
      computeExposures.mockRestore();
    }
  });

  // branch review 85-tk-L3-T507-1 #3 #10: two deaths of ONE millisecond —
  // the cut keeps the first by its log line; the second is outside
  // the panels' totals count every logged entry: the header says so when
  // the round was cut (the foreman's eyeball of the example page, 12-03)
  it("the kick, CC-chain and dispel panels say their totals include entries outside the analysis span, only where one is listed", () => {
    for (const [src, n] of [
      [m, 1],
      [base, 0],
    ] as const) {
      const r = render(
        <div>
          <KickDashboard rows={deriveKickDash(src)} />
          <CCChainPanel rows={deriveCCChainDash(src).rows} />
          <DispelDashboard dash={deriveDispelDash(src)} />
        </div>,
      );
      for (const id of ["kick-dash", "cc-chain-dash", "dispel-dash"])
        expect(
          r.container.querySelectorAll(
            `[data-testid=${id}] [data-testid=outside-span-totals]`,
          ),
        ).toHaveLength(n);
      r.unmount();
    }
  });

  it("a death of the end's own millisecond that the cut left out is marked, by membership not by its second", () => {
    const two = JSON.parse(JSON.stringify(base)) as typeof base;
    const ps = Object.values(two.units).filter(
      (u) => u.kind === "Player",
    ) as unknown as Array<{
      id: string;
      name: string;
      reaction?: unknown;
      deaths: Array<Record<string, unknown>>;
    }>;
    const [a, ...rest] = ps;
    const b = rest.find((p) => p.reaction === a!.reaction)!;
    const die = (u: typeof b, line: number) =>
      u.deaths.push({
        timestamp: two.startTime + 40_000,
        lineIndex: line,
        eventName: "UNIT_DIED",
        spellId: 0,
        spellName: "",
        srcId: "",
        srcName: "",
        destId: u.id,
        destName: u.name,
        unconscious: false,
      });
    die(a!, 101);
    die(b, 102);
    const recaps = deriveDeathRecaps(two);
    expect(recaps).toHaveLength(2);
    const marked = recaps.filter((r) => r.afterAnalysedEnd);
    // line 101 ends the round; the death on line 102 is outside it
    expect(marked.map((r) => r.unitId)).toEqual([b.id]);
    for (const r of marked) {
      expect(r.missedExternals).toEqual([]);
      expect(r.events.every((e) => e.panic === undefined)).toBe(true);
    }
    const deaths = deriveKeyMoments(two).filter((k) => k.kind === "death");
    expect(deaths.filter((k) => k.afterAnalysedEnd).length).toBe(marked.length);
  });
});
