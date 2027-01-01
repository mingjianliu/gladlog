/**
 * Everything kept between two questions, found by itself
 * (`packages/analysis/test/support/keptStores.ts`), and tried one by one
 * (review of d6d28dddf: a table written by hand missed whole families, and
 * nothing held what it said).
 *
 *  - Every place has a row in `keptStores.tsv`: a static table, a switch, or a
 *    reading of a match. One that is new, or gone, is red.
 *  - Every store the stack writes to while it answers is tried: made to hand
 *    out what it kept of another round whatever it is asked by ("stuck"), it
 *    must make some answer of this round wrong. One whose key could be dropped
 *    unseen has no witness, and is red.
 *  - One that compares what it kept inside the entry ("guarded") must answer
 *    right even then, and have kept something else for the other round.
 *  - Those the written rounds do not bring to bear ("direct") are asked through
 *    their own reader, of two units that differ in what it reads.
 *  - With all of them forgetting, the answers are the same.
 *
 * Not tried here: what a store compares inside an entry (content, lengths):
 * `packages/analysis/test/stackKeptAnswers.test.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";

import {
  forbiddenStores,
  importClosure,
  keptStores,
  SRC,
} from "@gladlog/analysis/test/support/keptStores";

import {
  AFTER_1215,
  BEFORE_1215,
  writtenRound,
} from "./support/writtenRounds";

const stores = keptStores(
  importClosure(
    readdirSync(join(SRC, "actionWindows"))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => join(SRC, "actionWindows", f)),
  ),
);
const TABLE = new URL(
  "../../analysis/test/support/keptStores.tsv",
  import.meta.url,
);
const rows = new Map(
  readFileSync(TABLE, "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [at, what, witness, note] = l.split("\t") as string[];
      return [at!, { what, witness, note }] as const;
    }),
);

describe("留存的写法", () => {
  const files = importClosure(
    readdirSync(join(SRC, "actionWindows"))
      .filter((f) => f.endsWith(".ts"))
      .map((f) => join(SRC, "actionWindows", f)),
  );
  it("只用找得到的几种:别的写法一处都没有", () => {
    expect(forbiddenStores(files)).toEqual([]);
  });
  it("对局的读数只留在按对象弱引用的表里", () => {
    const kinds = new Map(stores.map((s) => [s.at, s.kind]));
    expect(
      [...rows].flatMap(([at, r]) =>
        r.what === "round" &&
        !["WeakMap", "WeakSet", "perLoadout"].includes(kinds.get(at) ?? "")
          ? [`${at}: ${kinds.get(at)}`]
          : [],
      ),
    ).toEqual([]);
  });
  const factory = `export function keep(f) { const m = new WeakMap(); return (x) => { m.set(x, f(x)); return m.get(x); }; }
export function table() { return new WeakMap(); }`;
  it.each([
    ["当场执行的闭包", `const last = (() => { let v; return (x) => (v ??= x); })();`],
    ["自家类的单例", `class Kept { m = new Map(); }\nconst one = new Kept();`],
    ["类上的静态容器", `class Kept { static m = new Map(); }`],
    ["换了名字的工厂", `import { keep as memo } from "./f";\nconst read = memo((x) => x);`],
    ["直接交出容器的工厂", `import { table } from "./f";\nconst t = table();\nexport function put(k) { t.set(k, 1); }`],
  ])("认得出:%s", (_name, text) => {
    const at = (name: string) => join(SRC, name);
    const of = (path: string) => (path === at("f.ts") ? factory : text);
    expect(forbiddenStores([at("f.ts"), at("x.ts")], of)).toHaveLength(1);
  });
});

describe("留存点清单", () => {
  it("自动找出来的每一处都在表里,表里没有多余的", () => {
    expect(stores.map((s) => s.at).filter((at) => !rows.has(at))).toEqual([]);
    const there = new Set(stores.map((s) => s.at));
    expect([...rows.keys()].filter((at) => !there.has(at))).toEqual([]);
  });
  it("每处归了类;对局的读数有见证,或写明是基线的、没有见证", () => {
    const bad = [...rows].filter(
      ([, r]) =>
        !["table", "switch", "round"].includes(r.what!) ||
        (r.what === "round" &&
          !["stuck", "guarded", "direct", "baseline"].includes(r.witness!)) ||
        // (what a guard compares is said)
        (r.witness === "guarded" && !r.note),
    );
    expect(bad.map(([at]) => at)).toEqual([]);
  });
});

type Mode = "normal" | "stuck" | "forget";
interface Watched {
  mode: Mode;
  /** what it kept last, of whatever */
  last: unknown;
  /** how often it handed that out, whoever asked ("stuck") */
  served: number;
}
const Real = globalThis.WeakMap;
const RealSet = globalThis.WeakSet;

/** The analysis loaded with its stores watched, and a way to ask it. */
async function watchedAnalysis() {
  const byLine = new Map(
    stores.map((s) => [`${s.at.split("#")[0]}:${s.line}`, s.at]),
  );
  const made = new Map<string, Watched>();
  const written = new Set<string>();
  let asking = false;
  /** the place the container being made is at, if it is one */
  const register = (store: Watched): string => {
    for (const line of (new Error().stack ?? "").split("\n")) {
      const on = /analysis\/src\/([^:?]+)(?:\?[^:]*)?:(\d+)/.exec(line);
      const at = on && byLine.get(`${on[1]}:${on[2]}`);
      if (!at || made.has(at)) continue;
      made.set(at, store);
      return at;
    }
    return "";
  };
  class Store<K extends object, V> extends Real<K, V> implements Watched {
    at = "";
    mode: Mode = "normal";
    last: V | undefined;
    served = 0;
    constructor(entries?: ReadonlyArray<readonly [K, V]> | null) {
      super(entries);
      this.at = register(this);
    }
    override get(k: K) {
      if (this.mode === "forget") return undefined;
      if (this.mode === "stuck" && this.last !== undefined) {
        this.served++;
        return this.last;
      }
      return super.get(k);
    }
    override has(k: K) {
      if (this.mode === "forget") return false;
      if (this.mode === "stuck" && this.last !== undefined) return true;
      return super.has(k);
    }
    override set(k: K, v: V) {
      if (this.at) {
        if (this.mode === "normal") this.last = v;
        if (asking) written.add(this.at);
      }
      return super.set(k, v);
    }
  }
  class StoreOfSeen<K extends object> extends RealSet<K> implements Watched {
    at = "";
    mode: Mode = "normal";
    last: true | undefined;
    served = 0;
    constructor(entries?: readonly K[] | null) {
      super(entries);
      this.at = register(this);
    }
    override has(k: K) {
      if (this.mode === "forget") return false;
      if (this.mode === "stuck" && this.last) {
        this.served++;
        return true;
      }
      return super.has(k);
    }
    override add(k: K) {
      if (this.at) {
        if (this.mode === "normal") this.last = true;
        if (asking) written.add(this.at);
      }
      return super.add(k);
    }
  }
  globalThis.WeakMap = Store as never;
  globalThis.WeakSet = StoreOfSeen as never;
  vi.resetModules();
  try {
    const { ensureAnalysisData } = await import("@gladlog/analysis");
    await ensureAnalysisData();
    const { setActionStack } = await import(
      "@gladlog/analysis/src/actionWindows/enable"
    );
    const { prepareAnalysedRound } = await import(
      "@gladlog/analysis/src/utils/arenaLeave"
    );
    const { unitCooldownLedger } = await import(
      "@gladlog/analysis/src/utils/cooldowns"
    );
    const { parseRawStreams } = await import(
      "@gladlog/analysis/src/utils/rawStreams"
    );
    const { stackProvider, stackRoundOf } = await import(
      "@gladlog/analysis/src/utils/stackReadiness"
    );
    const { toLegacySafe } = await import(
      "../src/renderer/src/report/derive/legacySource"
    );
    const { storedRounds } = await import("./support/productSurface");
    setActionStack("D", { unknown: "drop", foeOpening: true });

    const kept = new Map<string, ReturnType<typeof storedRounds>[0]["source"]>();
    /** every answer of a new copy of the round */
    const ask = (rawText: string, stepMs = 30_000): string => {
      if (!kept.has(rawText)) kept.set(rawText, storedRounds(rawText)[0]!.source);
      const source = kept.get(rawText)!;
      const out: unknown[] = [];
      try {
        const { combat } = prepareAnalysedRound(
          toLegacySafe({ ...structuredClone(source) }) as never,
          parseRawStreams(rawText, source.startTime, undefined, {
            roundLines: true,
          }),
        ) as unknown as { combat: never };
        const round = combat as unknown as {
          startTime: number;
          endTime: number;
          units: Record<string, { id: string; info?: unknown }>;
        };
        const players = Object.values(round.units).filter((u) => u.info);
        asking = true;
        const on = stackRoundOf(combat);
        const p = stackProvider();
        for (const u of players) {
          const buttons = unitCooldownLedger(u as never, combat);
          out.push(
            buttons.map((b) => [b.spellId, b.cooldownSeconds, b.charges, b.casts.length]),
          );
          for (let ms = round.startTime + 3000; ms < round.endTime; ms += stepMs) {
            for (const { spellId } of buttons)
              out.push(
                p.cooldown(on, u.id, spellId, ms, u.id),
                p.control(on, u.id, spellId, true, ms),
                p.reach(on, u.id, spellId, players[0]!.id, ms),
              );
            const first = buttons[0]?.spellId;
            if (first) out.push(p.gcd(on, u.id, first, ms));
            out.push(p.life(on, u.id, ms));
          }
          out.push(p.controlPlaces(on, u.id));
          out.push(p.cooldownPlaces(on, u.id, round.startTime, round.endTime));
        }
      } catch (e) {
        out.push(`threw ${String(e)}`);
      } finally {
        asking = false;
      }
      return JSON.stringify(out);
    };
    return { made, written, ask, direct: await directReaders() };
  } finally {
    globalThis.WeakSet = RealSet;
    globalThis.WeakMap = Real;
  }
}

/** For each: its reader asked of two units (0, 1) that differ in what it reads. */
async function directReaders(): Promise<
  Record<string, (which: 0 | 1) => unknown>
> {
  const { LogEvent, CombatUnitClass, CombatUnitSpec } = await import(
    "@gladlog/parser-compat"
  );
  const h = await import("@gladlog/analysis/test/ported/testHelpers");
  const hp = await import("@gladlog/analysis/src/utils/advancedActions");
  const T = Date.UTC(2026, 11, 20);
  const row = (ms: number, max: number, cur: number) =>
    h.makeAdvancedAction(T + ms, 0, 0, max, cur);
  const unit = (fields: object, id = "unit-1") =>
    h.makeUnit(id, fields as never);
  const calm = () => unit({ advancedActions: [row(0, 1000, 500), row(900, 1000, 400)] });
  const aura = (event: string, id: string, ms: number, dest = "unit-1", src = dest) =>
    h.makeAuraEvent(event as never, id, T + ms, src, dest);
  const cast = (id: string, ms: number, src = "unit-1", dest = src) =>
    h.makeSpellCastEvent(id, T + ms, dest, dest, src, src);
  const entries = (m: ReadonlyMap<{ timestamp: number }, number>) =>
    [...m].map(([r, v]) => [r.timestamp, Math.round(v)]);

  const grown = () =>
    unit({ advancedActions: [row(0, 1000, 500), row(100, 1000, 700), row(200, 1200, 700)] });
  const bear = () =>
    unit({
      advancedActions: [
        [17_000, 1_100_020, 930_000],
        [17_518, 1_100_020, 927_117],
        [17_561, 1_100_020, 1_066_184],
        [17_656, 1_100_020, 1_066_184],
        [18_098, 1_644_523, 1_387_069],
        [18_500, 1_644_523, 1_387_069],
      ].map(([ms, max, cur]) => row(ms!, max!, cur!)),
    });
  const leaver = (lastHp: number) =>
    unit({
      advancedActions: [row(5000, 1000, 600), row(9830, 1000, lastHp), row(9950, 1000, 1000), row(10_070, 1000, 1000)],
      auraEvents: [aura(LogEvent.SPELL_AURA_REMOVED, hp.ARENA_LEAVE_AURA_ID, 10_230)],
    });

  const { hasteRatingRead, STAT_BLOCK_LENGTH } = await import(
    "@gladlog/analysis/src/data/hasteRating"
  );
  const { dropSupersededAuraBreaks } = await import(
    "@gladlog/analysis/src/utils/auraRebroadcast"
  );
  const { ccLengthIsDrEvidence } = await import(
    "@gladlog/analysis/src/utils/ccTrinketAnalysis"
  );
  const { isStasisReplayCast, stasisDoseWalks } = await import(
    "@gladlog/analysis/src/utils/combatStates"
  );
  const { stasisCastKind } = await import("@gladlog/analysis/src/utils/rescueState");
  const { roundFingerprint, roundValue, unitTokens } = await import("@gladlog/analysis/src/utils/combatMemo");
  const { talentReplacementsOf } = await import("@gladlog/analysis/src/utils/cooldowns");
  const { spellRangeForCaster } = await import("@gladlog/analysis/src/utils/spellRange");
  const { prefixCombat } = await import(
    "@gladlog/analysis/src/actionWindows/actionUnitPrefix"
  );
  const { makeReplayCooldown } = await import(
    "@gladlog/analysis/src/utils/replayCooldown"
  );

  const broken = (withRemoved: boolean) => [
    aura(LogEvent.SPELL_AURA_APPLIED, "118", 0),
    aura(LogEvent.SPELL_AURA_BROKEN, "118", 1000),
    ...(withRemoved ? [aura(LogEvent.SPELL_AURA_REMOVED, "118", 1000)] : []),
  ];
  const stunned = (by: "sanctuary" | "nothing") => {
    const holder = unit({
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "853", 0, "unit-1", "foe"),
        aura(LogEvent.SPELL_AURA_REMOVED, "853", 2000, "unit-1", "foe"),
      ],
    });
    const paladin = unit(
      { spellCastEvents: by === "sanctuary" ? [cast("210256", 1990, "pal", "unit-1")] : [] },
      "pal",
    );
    return ccLengthIsDrEvidence(
      holder,
      { spellId: "853", applyMs: T, removeMs: T + 2000 },
      T,
      undefined,
      [holder, paladin],
    );
  };
  const evoker = (stored: string) =>
    unit({
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 1000),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 2400),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 2900),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 4000),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 4000),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 9000),
      ],
      spellCastEvents: [
        cast("370537", 1001),
        cast(stored, 2400),
        cast("366155", 2900),
        cast("374251", 4000),
        cast(stored, 9010),
      ],
    });
  const jumps = (on: boolean) => {
    const u = unit({
      spec: CombatUnitSpec.Priest_Discipline,
      class: CombatUnitClass.Priest,
      spellCastEvents: [cast("10060", 10_000)],
      advancedActions: (on ? [92_695, 92_703, 91_068, 91_091] : [92_695, 92_703, 92_710, 92_720]).map(
        (ms, lineIndex) => {
          const a = row(ms, 1000, 1000);
          a.logLine.lineIndex = lineIndex;
          return a;
        },
      ),
    });
    const combat = { startTime: T, endTime: T + 200_000, units: { "unit-1": u }, startInfo: {} };
    return makeReplayCooldown(combat as never, u)(T + 128_751, "live");
  };
  const { ownProcMarkers } = await import(
    "@gladlog/analysis/src/utils/procTriggeredCast"
  );
  const { replayFailuresOf } = await import("@gladlog/analysis/src/utils/rawStreams");
  const { combatUpToRoundOver } = await import("@gladlog/analysis/src/utils/arenaLeave");
  const { buffFullDurationForCaster } = await import(
    "@gladlog/analysis/src/utils/buffDuration"
  );
  const logged = writtenRound(AFTER_1215).split("\n");
  const loggedAt = Date.parse(`${AFTER_1215} 20:10:00.000-04:00`);
  // Shadow Word: Pain grows by each Penance bolt, to the next row of it there
  const pressed = [cast("589", 1000, "priest", "unit-1")];
  const painFor = (refreshedAt: number) =>
    buffFullDurationForCaster(
      "589",
      unit(
        {
          spec: CombatUnitSpec.Priest_Discipline,
          info: { talents: [{ id1: 82597, id2: 103726, count: 1 }], pvpTalents: [] },
          damageOut: [
            {
              spellId: "47666",
              destUnitId: "unit-1",
              logLine: { event: LogEvent.SPELL_DAMAGE, timestamp: T + 5000 },
            },
          ],
          spellCastEvents: pressed,
        },
        "priest",
      ),
      T + 1000,
      {
        onUnitId: "unit-1",
        onUnitAuras: [
          aura(LogEvent.SPELL_AURA_APPLIED, "589", 1000, "unit-1", "priest"),
          aura(LogEvent.SPELL_AURA_REFRESH, "589", refreshedAt, "unit-1", "priest"),
        ] as never,
      },
    );

  return {
    "utils/procTriggeredCast.ts#cache": (w) =>
      ownProcMarkers(
        unit({ auraEvents: w ? [aura(LogEvent.SPELL_AURA_APPLIED, "382912", 0)] : [] }),
      ).length,
    "utils/rawStreams.ts#FAILURES": (w) =>
      replayFailuresOf({
        startTime: loggedAt,
        durationInSeconds: 236,
        rawLines: w ? logged : [],
      } as never).length,
    "utils/arenaLeave.ts#IS_CUT": (w) =>
      (combatUpToRoundOver({
        startTime: T,
        endTime: T + 20_000,
        startInfo: { bracket: "3v3" },
        units: {
          u: unit({
            info: { teamId: "0", talents: [] },
            deathRecords: [{ timestamp: T + (w ? 7000 : 5000) }],
            damageIn: [h.makeDamageEvent(T + 15_000, 1, "unit-1")],
          }),
        },
      } as never) as { endTime: number }).endTime - T,
    "utils/buffDuration.ts#reapplicationRowsCache": (w) => painFor(w ? 9000 : 3000),
    "actionWindows/actionUnitPrefix.ts#snapshots": (w) =>
      prefixCombat(
        { startTime: T, endTime: T + 9000, units: { u: unit({ spellCastEvents: [cast(w ? "1" : "2", 100)] }) } } as never,
        T + 500,
      ).units.u!.spellCastEvents.map((c) => c.spellId),
    "data/hasteRating.ts#eraCache": (w) =>
      hasteRatingRead({
        info: { statValues: Array.from({ length: STAT_BLOCK_LENGTH }, () => 500) },
        logClockOffsetMs: 0,
        spellCastEvents: [{ logLine: { timestamp: w ? T : Date.UTC(2025, 0, 1) } }],
      } as never),
    "utils/advancedActions.ts#staleMaxHpRowsCache": (w) => entries(hp.staleMaxHpNewMax(w ? grown() : calm())),
    "utils/advancedActions.ts#neitherScaleCache": (w) => entries(hp.neitherScaleHpRows(w ? bear() : calm())),
    "utils/advancedActions.ts#arenaLeaveCutCache": (w) => hp.arenaLeaveCutIndex(w ? leaver(110) : grown()),
    "utils/advancedActions.ts#hpReadingRowsCache": (w) =>
      hp.hpReadingRows(leaver(w ? 110 : 220)).map((r) => r.advancedActorCurrentHp),
    "utils/auraRebroadcast.ts#auraBreakPairingCache": (w) =>
      dropSupersededAuraBreaks(broken(!!w) as never).map((a) => (a as { logLine: { event: string } }).logLine.event),
    "utils/ccTrinketAnalysis.ts#sanctuaryPairsCache": (w) => stunned(w ? "sanctuary" : "nothing"),
    "utils/combatMemo.ts#tokens": (w) => {
      const one = {};
      return unitTokens([one]) === unitTokens([w ? {} : one]);
    },
    "utils/combatMemo.ts#values": (w) => {
      const u = unit({ spellCastEvents: w ? [cast("1", 0)] : [] });
      return roundValue({ units: { u } }, "test", roundFingerprint({ startTime: 0, endTime: 1 }, [u]), () => ({
        casts: u.spellCastEvents.length,
      }));
    },
    "utils/combatStates.ts#stasisDoseWalksCache": (w) =>
      JSON.stringify(stasisDoseWalks(evoker(w ? "355936" : "364343"))),
    "utils/combatStates.ts#stasisReplayRowsCache": (w) =>
      isStasisReplayCast(evoker(w ? "355936" : "364343"), "355936", T + 9010),
    "utils/rescueState.ts#stasisWindowsByActor": (w) => {
      const row = evoker("355936").spellCastEvents.at(-1)!;
      const actor = w
        ? { ...evoker("355936"), spellCastEvents: [...evoker("355936").spellCastEvents.slice(0, -1), row] }
        : unit({});
      return stasisCastKind(actor, row as never, "live");
    },
    "utils/replayCooldown.ts#clockCache": (w) => jumps(!!w).map((r) => [r.id, r.state]),
    "utils/cooldowns.ts#talentReplacementsCache": (w) => {
      // Ultimate Sacrifice takes Blessing of Sacrifice's place
      const r = talentReplacementsOf(
        unit({
          spec: CombatUnitSpec.Paladin_Holy,
          info: { talents: [], pvpTalents: w ? ["199452"] : [] },
        }),
      );
      return [[...r.procOnly], [...r.pressedAs]];
    },
    "utils/spellRange.ts#held": (w) => // Phantom Reach
      spellRangeForCaster(
        unit({
          spec: CombatUnitSpec.Priest_Discipline,
          class: CombatUnitClass.Priest,
          info: { talents: [] },
          spellCastEvents: w ? [cast("459559", 0)] : [],
        }),
        "17",
      ),
  };
}

describe("留存点逐个试", () => {
  it("粘住任何一处,下一回合就答错;自己会核对的照样答对;全都忘掉,答案不变", async () => {
    const { made, written, ask, direct } = await watchedAnalysis();
    const all = [
      writtenRound(AFTER_1215),
      // (two in a row from before 12.1.5: what only such a log goes through)
      writtenRound(BEFORE_1215, "paladin"),
      writtenRound(BEFORE_1215, "shaman", "havoc"),
      writtenRound(AFTER_1215, "shaman", "havoc"),
    ];
    const right = all.map((raw) => ask(raw));
    expect(all.map((raw) => ask(raw))).toEqual(right);
    const witnessed = (by: string) =>
      [...rows].flatMap(([at, r]) => (r.witness === by ? [at] : []));

    /** `next` asked while the store hands out what it kept of `other` */
    const stuck = (at: string, other: () => unknown, next: () => unknown) => {
      const store = made.get(at)!;
      store.last = undefined;
      store.served = 0;
      other();
      const kept = store.last;
      store.mode = "stuck";
      try {
        const said = next();
        return { said, kept, served: store.served };
      } finally {
        store.mode = "normal";
      }
    };
    const wrong: string[] = [];
    for (const at of [...witnessed("stuck"), ...witnessed("guarded")]) {
      if (direct[at]) continue;
      const kept = new Set<string>();
      let served = 0;
      const caught = all.some((other, i) => {
        const next = (i + 1) % all.length;
        const got = stuck(at, () => ask(other), () => ask(all[next]!));
        // (a WeakMap inside shows nothing: each is another)
        kept.add(got.kept instanceof Real ? `#${i}` : inspect(got.kept, { depth: 4, maxArrayLength: 20 }));
        served += got.served;
        return got.said !== right[next];
      });
      // (a store nobody came back to shows nothing by staying right)
      if (!served) wrong.push(`${at}: nothing of another round was ever handed out`);
      const guarded = rows.get(at)!.witness === "guarded";
      if (caught === guarded) wrong.push(`${at}: ${caught ? "wrong" : "right"} while stuck`);
      if (guarded && kept.size < 2) wrong.push(`${at}: kept the same of every round`);
    }
    expect(witnessed("direct").filter((at) => !direct[at])).toEqual([]);
    for (const [at, read] of Object.entries(direct)) {
      const [first, second] = [read(0), read(1)].map((v) => JSON.stringify(v));
      if (first === second) wrong.push(`${at}: its two units read the same`);
      const got = stuck(at, () => read(0), () => read(1));
      if (!got.served) wrong.push(`${at}: nothing of the other unit was handed out`);
      const guarded = rows.get(at)!.witness === "guarded";
      const caught = JSON.stringify(got.said) !== second;
      if (caught === guarded) wrong.push(`${at}: ${caught ? "wrong" : "right"} while stuck`);
    }
    expect(wrong).toEqual([]);

    // whatever the stack wrote to has a witness
    expect(
      [...written]
        .filter(
          (at) => rows.get(at)?.what === "round" && !["stuck", "guarded", "direct"].includes(rows.get(at)!.witness!),
        )
        .sort(),
    ).toEqual([]);

    for (const at of ["stuck", "guarded", "direct"].flatMap(witnessed))
      if (rows.get(at)!.note !== "holds") made.get(at)!.mode = "forget";
    expect(all.map((raw) => ask(raw))).toEqual(right);
  }, 600_000);
});
