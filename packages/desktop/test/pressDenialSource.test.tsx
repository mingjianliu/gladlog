// @vitest-environment jsdom
/**
 * "Did not press" may be printed only where the log can show it (user ruling
 * 2026-12-31). Two halves:
 *
 *  1. A source sweep: every string the product can print — each literal,
 *     template and JSX text of analysis/src and desktop/src, comments left out
 *     — goes through the gate's own matcher (`pressDenialsIn`). What it finds
 *     must be exactly SAID: the same text, at the same place, as often. A
 *     corpus prompt shows only the sentences that corpus happened to trigger.
 *  2. Each registered sentence names the path that prints it. The path runs
 *     from a real round to the text the reader sees: with the player's refused
 *     presses in the log it says the sentence; without them the neutral one
 *     stands in the same place, and nothing on the page denies a press.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  buildDeepDivePack,
  ensureAnalysisData,
  type RawStreams,
} from "@gladlog/analysis";
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import { pressDenialsIn } from "../../eval/src/quality/promptQualityCheck";
import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { DeathRecapCard } from "../src/renderer/src/report/components/DeathRecapCard";
import { GcdSwimlane } from "../src/renderer/src/report/components/GcdSwimlane";
import { VerdictLine } from "../src/renderer/src/report/components/VerdictLine";
import { prepareAnalysisRound } from "../src/renderer/src/report/derive/analysisInput";
import { laneNotesFromRecaps } from "../src/renderer/src/report/derive/deathReasons";
import {
  type DeathRecap,
  deathRecapsOfLegacy,
} from "../src/renderer/src/report/derive/deathRecap";
import { toLegacySafe } from "../src/renderer/src/report/derive/legacySource";
import { deriveMistakesUncached } from "../src/renderer/src/report/derive/mistakes";
import { deriveReplay } from "../src/renderer/src/report/derive/replay";
import type { StoredMatch } from "../src/renderer/src/report/derive/types";
import type { Language } from "../src/shared/i18n";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const PACKAGES = join(__dirname, "../..");
const ROOTS = ["analysis/src", "desktop/src"];
const I18N = "desktop/src/shared/i18n/";
const REPORT = "desktop/src/renderer/src/report/";

// ---------------------------------------------------------------- the paths

const PALADIN = "Player-1-00000001";
const HEALER = "Player-1-00000003";
const HUNTER = "Player-1-00000006";
const DEATH_S = 40;

/** One refused press each: [unit, spell id, second]. */
type Refused = [unit: string, spellId: number, tSeconds: number];
const streams = (...rows: Refused[]): RawStreams => ({
  available: true,
  manaSamples: [],
  castFailed: rows.map(([unitGuid, spellId, tSeconds]) => ({
    unitGuid,
    spellId,
    spellName: `spell-${spellId}`,
    tSeconds,
    reason: "Not yet recovered",
  })),
});

/** Worked out on first use and kept: the paths only read it. */
const once = <T,>(make: () => T) => {
  let made: { value: T } | undefined;
  return () => (made ??= { value: make() }).value;
};

const plainRound = once(loadRealMatchFixture);

/** The real round with the paladin dead at 0:40, Divine Shield ready, after
 * ten seconds in which the healer casts nothing. */
const deathRound = once((): StoredMatch => {
  const m = loadRealMatchFixture();
  const endMs = m.startTime + DEATH_S * 1000;
  const before = (x: { timestamp: number }) =>
    x.timestamp > endMs - 10_000 && x.timestamp < endMs;
  const dead = m.units[PALADIN]! as unknown as {
    name: string;
    deaths: unknown[];
    advancedSamples: { timestamp: number; hp: number; maxHp: number }[];
  };
  dead.deaths.push({
    timestamp: endMs,
    eventName: "UNIT_DIED",
    spellId: 0,
    spellName: "",
    srcId: "",
    srcName: "",
    destId: PALADIN,
    destName: dead.name,
    unconscious: false,
  });
  dead.advancedSamples.filter(before).forEach((s, i, all) => {
    s.hp = Math.round(s.maxHp * (0.9 - (0.8 * i) / all.length));
  });
  const healer = m.units[HEALER]! as unknown as {
    casts: { timestamp: number }[];
  };
  healer.casts = healer.casts.filter((c) => !before(c));
  return m;
});
const deathLegacy = once(() => toLegacySafe(deathRound()));
const deathReplay = once(() => deriveReplay(deathRound()));

/** The real round as the hunter's page, Trueshot and Volley never pressed:
 * both were up while the enemy healer sat in Blinding Light → Freezing Trap. */
const heldBurstRound = once((): StoredMatch => {
  const m = loadRealMatchFixture();
  m.playerId = HUNTER;
  const hunter = m.units[HUNTER]! as unknown as {
    casts: { spellId: number | string }[];
  };
  hunter.casts = hunter.casts.filter(
    (c) => !["288613", "260243"].includes(String(c.spellId)),
  );
  return m;
});

const recaps = new Map<string, DeathRecap>();
const recapOf = (raw: RawStreams | null, lang: Language): DeathRecap => {
  const key = `${lang} ${JSON.stringify(raw)}`;
  let found = recaps.get(key);
  if (!found) {
    found = deathRecapsOfLegacy(deathLegacy(), lang, raw ?? undefined).find(
      (r) => r.unitId === PALADIN,
    )!;
    // the one immunity the paths are about
    expect(found.availableImmunities.map((i) => i.spellId)).toEqual(["642"]);
    recaps.set(key, found);
  }
  return found;
};

/** What one path printed: everything on it, and the places that hold the
 * sentence this path is about. */
interface Print {
  whole: string;
  places: string[];
}
const lineByLine = (root: Element): string => {
  // one line per text node: run together, "not pressed" + "Divine Shield" is
  // one word the matcher does not know
  const lines: (string | null)[] = [];
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) lines.push(nodes.currentNode.textContent);
  root
    .querySelectorAll("[aria-label], [title]")
    .forEach((e) =>
      lines.push(e.getAttribute("aria-label"), e.getAttribute("title")),
    );
  return lines.filter(Boolean).join("\n");
};
/** The page, and in it the elements at `place` that name Divine Shield. */
const inPage = (el: ReactElement, lang: Language, place: string): Print => {
  // no bridge in this test: the provider falls back to the browser's language
  Object.defineProperty(navigator, "language", {
    configurable: true,
    value: lang === "zh" ? "zh-CN" : "en-US",
  });
  const c = render(<LangProvider>{el}</LangProvider>).container;
  const out = {
    whole: lineByLine(c),
    places: [...c.querySelectorAll(place)]
      .map((e) => e.textContent ?? "")
      .filter((t) => t.includes("Divine Shield")),
  };
  cleanup();
  return out;
};
const cards = (
  type: string,
  round: StoredMatch,
  raw: RawStreams | null,
  lang: Language,
  spell: string,
): Print => {
  const texts = deriveMistakesUncached(round, null, lang, raw)
    .filter((m) => m.type === type)
    .map((m) => m.detail)
    .filter((t) => t.includes(spell));
  return { whole: texts.join("\n"), places: texts };
};

interface PrintPath {
  /** whose presses the sentence is about */
  unit: string;
  /** a press of theirs, refused, that the sentence would deny */
  refused: Refused;
  print: (raw: RawStreams | null, lang: Language) => Print;
  /** what the place says instead when the press cannot be denied, written out
   * here: a page that lost the place, or its text, denies nothing either.
   * No zh: the prompt is written in English alone. */
  neutral: { zh?: string; en: string };
}
const PATHS = {
  noHealCast: {
    unit: HEALER,
    // a trinket: nothing says it is or is not a heal
    refused: [HEALER, 336126, DEATH_S - 5],
    neutral: {
      en: "with no successful heal cast logged (free to cast; no other successful cast logged)",
    },
    print: (raw) => {
      const lines = prepareAnalysisRound(
        deathRound(),
        "m",
        raw ?? undefined,
      )!.input.richContext.split("\n");
      const places = lines.filter((l) => /\[YOU\] \[NO HEAL CAST\]/.test(l));
      return { whole: places.join("\n"), places };
    },
  },
  deepDive: {
    unit: PALADIN,
    refused: [PALADIN, 642, DEATH_S - 2],
    neutral: {
      zh: "Divine Shield 可用，未见成功施放(",
      en: "Divine Shield ready, no successful cast logged (",
    },
    print: (raw, lang) => {
      const labels = buildDeepDivePack(
        deathLegacy(),
        { eventIds: [] } as never,
        0,
        [],
        undefined,
        { fromS: 20, toS: DEATH_S },
        lang,
        raw,
      )!.items.map((i) => i.label);
      return {
        whole: labels.join("\n"),
        places: labels.filter((l) => l.includes("Divine Shield")),
      };
    },
  },
  deathCard: {
    unit: PALADIN,
    refused: [PALADIN, 642, DEATH_S - 2],
    neutral: {
      zh: "死亡时可用，未见成功施放:Divine Shield",
      en: "Available at death, no successful cast logged: Divine Shield",
    },
    print: (raw, lang) =>
      inPage(
        <DeathRecapCard recap={recapOf(raw, lang)} onClose={() => {}} />,
        lang,
        ".rpt-recap-verdictish",
      ),
  },
  verdict: {
    unit: PALADIN,
    refused: [PALADIN, 642, DEATH_S - 2],
    neutral: {
      zh: "可用未见施放Divine Shield",
      en: "Up, no cast loggedDivine Shield",
    },
    print: (raw, lang) =>
      inPage(
        <VerdictLine recap={recapOf(raw, lang)} onOpen={() => {}} />,
        lang,
        ".rpt-verdict-row",
      ),
  },
  swimlane: {
    unit: PALADIN,
    refused: [PALADIN, 642, DEATH_S - 2],
    neutral: {
      zh: "Divine Shield 可用，未见成功施放",
      en: "Divine Shield up, no successful cast logged",
    },
    print: (raw, lang) => {
      const m = deathRound();
      const { tracks } = deathReplay();
      return inPage(
        <GcdSwimlane
          source={m}
          tracks={tracks}
          t={m.startTime}
          startTime={m.startTime}
          endTime={m.endTime}
          selUnits={Object.fromEntries(tracks.map((tr) => [tr.unitId, true]))}
          onToggle={() => {}}
          playing={false}
          compact={false}
          notes={laneNotesFromRecaps(
            [recapOf(raw, lang)],
            m.startTime,
            new Map(),
          )}
        />,
        lang,
        "[data-testid=gcd-note]",
      );
    },
  },
  cdWaste: {
    unit: PALADIN,
    refused: [PALADIN, 471195, 60],
    neutral: {
      zh: "Lay on Hands 整场未见成功施放",
      en: "Lay on Hands: no successful cast ",
    },
    print: (raw, lang) =>
      cards("cd-waste", plainRound(), raw, lang, "Lay on Hands"),
  },
  syncWindow: {
    unit: HUNTER,
    refused: [HUNTER, 288613, 52],
    neutral: {
      zh: "均 ready，未见成功施放",
      en: "all ready, no successful cast logged",
    },
    print: (raw, lang) =>
      cards("missed-sync-window", heldBurstRound(), raw, lang, "Trueshot"),
  },
} satisfies Record<string, PrintPath>;
type PathName = keyof typeof PATHS;

// ------------------------------------------------------------- the register

/** Where the string sits (`siteOf`), its text, and the path that prints it —
 * or why no reader is told it. One entry per occurrence. */
const SAID: ReadonlyArray<{
  file: string;
  site: string;
  text: string;
  by: PathName | "name" | "note";
}> = [
  {
    file: "analysis/src/context/timelineSections/noHealCast.ts",
    site: "emitNoHealCastEntries.noHeal",
    text: "no heal pressed",
    by: "noHealCast",
  },
  {
    file: "analysis/src/context/timelineSections/noHealCast.ts",
    site: "emitNoHealCastEntries.pressed",
    text: "; nothing else pressed",
    by: "noHealCast",
  },
  {
    file: "analysis/src/analysis/deepDive.ts",
    site: "PACK_LABELS.zh.immunityAvailable",
    text: "可用未按",
    by: "deepDive",
  },
  {
    file: "analysis/src/analysis/deepDive.ts",
    site: "PACK_LABELS.en.immunityAvailable",
    text: "not pressed",
    by: "deepDive",
  },
  ...(
    [
      [
        "reportCards",
        "report.deathCard.unpressed",
        "Available at death but not pressed:",
        "死亡时可用而未按:",
        "deathCard",
      ],
      [
        "reportCards",
        "report.verdict.lblUnpressed",
        "Up, not pressed",
        "可用未按",
        "verdict",
      ],
      [
        "reportDerive",
        "report.mistakes.cdWaste",
        "{spell} never pressed this round",
        "{spell} 整场未按",
        "cdWaste",
      ],
      [
        "reportDerive",
        "report.mistakes.missedSyncWindow",
        "{healer} was CC'd by {cc} for {durationS}s; {readyCds} all ready, none pressed",
        "{healer} 被 {cc} 控 {durationS}s,{readyCds} 均 ready 未按",
        "syncWindow",
      ],
      [
        "reportReplay",
        "report.gcd.noteUnpressed",
        "{spell} up, not pressed",
        "{spell} 可用未按",
        "swimlane",
      ],
    ] as const
  ).flatMap(([file, site, en, zh, by]) => [
    { file: `${I18N}en/${file}.ts`, site, text: en, by },
    { file: `${I18N}zh/${file}.ts`, site, text: zh, by },
  ]),
  // names: a dictionary key, a row's kind
  {
    file: `${I18N}en/reportCards.ts`,
    site: "enReportCards",
    text: "report.deathCard.unpressed",
    by: "name",
  },
  {
    file: `${I18N}zh/reportCards.ts`,
    site: "zhReportCards",
    text: "report.deathCard.unpressed",
    by: "name",
  },
  {
    file: `${REPORT}components/DeathRecapCard.tsx`,
    site: "DeathRecapCard",
    text: "report.deathCard.unpressed",
    by: "name",
  },
  {
    file: `${REPORT}components/VerdictLine.tsx`,
    site: "VerdictLine.k",
    text: "unpressed",
    by: "name",
  },
  {
    file: `${REPORT}derive/deathReasons.ts`,
    site: "laneNotesFromRecaps.kind",
    text: "unpressed",
    by: "name",
  },
  // the legend of `readyDuringControl`: "whether or not actually pressed"
  {
    file: "analysis/src/analysis/buildFindingsPrompt.ts",
    site: "CHAIN_LEGENDS.death-setup",
    text: "not actually pressed",
    by: "note",
  },
  // notes of the registry and of a ruling, on no page and in no prompt
  {
    file: "analysis/src/data/candidateTypeRegistry.ts",
    site: "CANDIDATE_TYPE_REGISTRY.cd-waste.reason",
    text: "never pressed",
    by: "note",
  },
  {
    file: "analysis/src/data/healingVerdicts.ts",
    site: "HEALING_VERDICTS.55233.note",
    text: "没人治你的时候按,没按",
    by: "note",
  },
];

/** Kept as they are (coordinator's ruling D12, 2026-12-31): they say the
 * ability did not go off, which the log shows of anyone — like `[UNUSED]`, not
 * a denial of a press. Reworded or moved, they must be judged again. */
const KEPT_AS_RESULT: ReadonlyArray<{
  file: string;
  site: string;
  words: string;
}> = [
  {
    file: "analysis/src/context/peelOptions.ts",
    site: "PEEL_SECTION_HEADER",
    words: "and did not use.",
  },
  {
    file: "analysis/src/context/peelOptions.ts",
    site: "formatPeelOptions",
    words: " s, not used |",
  },
  {
    file: `${I18N}zh/reportReplay.ts`,
    site: "report.gcd.noteMissed",
    words: "{spell} 可用，没交",
  },
  {
    file: `${I18N}en/reportReplay.ts`,
    site: "report.gcd.noteMissed",
    words: "{spell} up, not given",
  },
];

/** Long prose: only its denials are registered. */
const NOTES = new Set(
  SAID.filter((s) => s.by === "note").map((s) => `${s.file} ${s.site}`),
);

/** Where each dictionary sentence above is asked for: once, on that path. */
const ASKED_FOR: Record<string, string> = {
  "report.deathCard.unpressed": "components/DeathRecapCard.tsx DeathRecapCard",
  "report.verdict.lblUnpressed": "components/VerdictLine.tsx VerdictLine.label",
  "report.mistakes.cdWaste": "derive/mistakes.ts candidateSentence",
  "report.mistakes.missedSyncWindow": "derive/mistakes.ts candidateSentence",
  "report.gcd.noteUnpressed": "components/GcdSwimlane.tsx LaneBody",
};

// ---------------------------------------------------------------- the sweep

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(p) && !/\.(?:test|spec|d)\.tsx?$/.test(p) ? [p] : [];
  });
}

/** A literal, a template or a `+` chain as one text, X for what is only
 * known at run time; null for anything else. */
function textOf(e: ts.Expression): string | null {
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isParenthesizedExpression(e)) return textOf(e.expression);
  if (ts.isTemplateExpression(e))
    return (
      e.head.text +
      e.templateSpans
        .map((s) => (textOf(s.expression) ?? "X") + s.literal.text)
        .join("")
    );
  if (
    ts.isBinaryExpression(e) &&
    e.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const [a, b] = [textOf(e.left), textOf(e.right)];
    return a === null && b === null ? null : (a ?? "X") + (b ?? "X");
  }
  return null;
}

/** The named declarations and properties around a node, outermost first. */
function siteOf(n: ts.Node): string {
  const names: string[] = [];
  for (let p = n.parent; p; p = p.parent)
    if (
      (ts.isVariableDeclaration(p) ||
        ts.isFunctionDeclaration(p) ||
        ts.isClassDeclaration(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isPropertyDeclaration(p) ||
        ts.isPropertyAssignment(p)) &&
      p.name &&
      p.name !== n &&
      !ts.isObjectBindingPattern(p.name) &&
      !ts.isArrayBindingPattern(p.name)
    )
      names.unshift(
        ts.isStringLiteralLike(p.name) ? p.name.text : p.name.getText(),
      );
  return names.join(".");
}

interface Printed {
  file: string;
  site: string;
  text: string;
}
function printedTexts(file: string, source: string): Printed[] {
  const out: Printed[] = [];
  const add = (n: ts.Node, text: string) => {
    const site = siteOf(n);
    out.push({
      file,
      // a dictionary entry is known by its key
      site: file.startsWith(I18N) ? site.replace(/^\w+\./, "") : site,
      text: text.trim(),
    });
  };
  const visit = (n: ts.Node): void => {
    if (
      ts.isImportDeclaration(n) ||
      ts.isExportDeclaration(n) ||
      ts.isTypeNode(n)
    )
      return;
    if (ts.isJsxText(n)) add(n, n.text);
    const t = ts.isExpression(n) ? textOf(n) : null;
    if (t !== null) add(n, t);
    ts.forEachChild(n, visit);
  };
  visit(
    ts.createSourceFile(
      file,
      source,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    ),
  );
  return out;
}

const row = (p: Printed) => `${p.file} | ${p.site} | ${p.text}`;
const printed = ROOTS.flatMap((r) => sourceFiles(join(PACKAGES, r))).flatMap(
  (p) => printedTexts(relative(PACKAGES, p), readFileSync(p, "utf8")),
);

beforeAll(() => ensureAnalysisData());

describe("源码里每一处否认按键都登记在它自己的位置上", () => {
  it("命中与登记逐条相同:位置、文字、出现次数", () => {
    const hits = printed
      .filter((p) => pressDenialsIn(p.text).length > 0)
      .map((p) =>
        NOTES.has(`${p.file} ${p.site}`)
          ? {
              ...p,
              text: pressDenialsIn(p.text)
                .map((d) => d.text)
                .join(),
            }
          : p,
      );
    expect(hits.map(row).sort()).toEqual(SAID.map(row).sort());
  });

  it("有意保留的「没用 / 没交」(D12):各在原处一条,匹配器不当成否认按键", () => {
    for (const { file, site, words } of KEPT_AS_RESULT) {
      const kept = printed.filter(
        (p) => p.file === file && p.site === site && p.text.includes(words),
      );
      expect(kept, `${file} ${site}`).toHaveLength(1);
      expect(pressDenialsIn(kept[0]!.text), words).toEqual([]);
    }
  });

  it("带凭据的词条只在登记的那一处取用", () => {
    const asked = Object.fromEntries(
      Object.keys(ASKED_FOR).map((key) => [
        key,
        printed
          .filter((p) => p.text === key && !p.file.startsWith(I18N))
          .map((p) => `${p.file.replace(REPORT, "")} ${p.site}`)
          .join(" + "),
      ]),
    );
    expect(asked).toEqual(ASKED_FOR);
    expect(
      SAID.filter((s) => s.file.startsWith(I18N) && s.by in PATHS)
        .map((s) => s.site)
        .filter((k) => !(k in ASKED_FOR)),
    ).toEqual([]);
  });

  it("拼接、模板、JSX 都读得到,同一句话换个位置就是另一条", () => {
    const denials = (src: string) =>
      printedTexts("a.tsx", src)
        .filter((p) => pressDenialsIn(p.text).length > 0)
        .map((p) => p.site);
    expect(denials('const a = "no heal " + "pressed";')).toEqual(["a"]);
    expect(denials("const a = `no ${x} pressed`;")).toEqual(["a"]);
    expect(denials("function f() { return <b>可用未按</b>; }")).toEqual(["f"]);
    expect(denials('const a = { b: { "c.d": "未按" }, e: "未按" };')).toEqual([
      "a.b.c.d",
      "a.e",
    ]);
    expect(denials("// nobody pressed it\nconst a = 1;")).toEqual([]);
  });
});

/** A registered text as the reader sees it: placeholders filled in. */
const filledIn = (text: string) =>
  new RegExp(
    text.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, "[^\\n]*?"),
  );

describe("登记的句子:看得见被拒按键才说,看不见就一句不否认", () => {
  it("每条路径都有登记的句子用它", () => {
    expect(
      [...new Set(SAID.map((s) => s.by).filter((b) => b in PATHS))].sort(),
    ).toEqual(Object.keys(PATHS).sort());
  });

  for (const [name, path] of Object.entries(PATHS) as [PathName, PrintPath][])
    for (const lang of ["zh", "en"] as const) {
      const neutral = path.neutral[lang];
      if (neutral === undefined) continue;
      const said = SAID.filter(
        (s) =>
          s.by === name &&
          (!path.neutral.zh || new RegExp(`[/.]${lang}[/.]`).test(row(s))),
      );
      const evidence: [string, RawStreams | null, boolean][] = [
        ["本人录的,没有被拒", streams([path.unit, 1, 5]), true],
        ["别人录的", streams(["Player-1-00000002", 1, 5]), false],
        ["谁的被拒都没有", streams(), false],
        ["没有原始流", null, false],
        [
          "本人录的,这一下被拒",
          streams([path.unit, 1, 5], path.refused),
          false,
        ],
      ];
      it.each(evidence)(`${name}(${lang}) %s`, (_, raw, seen) => {
        const { whole, places } = path.print(raw, lang);
        // the place is there, once, whatever it may say
        expect(places).toHaveLength(1);
        if (seen) {
          expect(said.length).toBeGreaterThan(0);
          for (const s of said) expect(places[0]).toMatch(filledIn(s.text));
          expect(places[0]).not.toContain(neutral);
        } else {
          expect(places[0]).toContain(neutral);
          expect(pressDenialsIn(whole).map((d) => d.text)).toEqual([]);
        }
      });
    }
});
