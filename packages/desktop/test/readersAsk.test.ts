/**
 * A reader the table calls moved to the action stack
 * (`packages/analysis/test/support/readinessReaders.tsv`, `stack`) asks it: on
 * the written rounds, somewhere under a question, its name is on the call
 * stack. The three-world ruler cannot tell a reader that falls back on the
 * ledger in silence from one with nothing to say; this can.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable";
import { setCombatMemoEnabledForTest } from "@gladlog/analysis/src/utils/combatMemo";
import {
  registerStackProvider,
  type StackProvider,
  stackProvider,
} from "@gladlog/analysis/src/utils/stackReadiness";
import {
  PACKAGES,
  tableRows,
} from "@gladlog/analysis/test/support/readinessReaders";
import ts from "typescript";

import { loadMatchFixture, loadRealMatchFixture } from "./fixtures/loadFixture";
import { productSurface, storedRounds } from "./support/productSurface";
import { inWorld } from "./support/threeWorlds";
import { AFTER_1215, BEFORE_1215, writtenRound } from "./support/writtenRounds";

const outlines = new Map<string, Array<[from: number, to: number, name: string]>>();
/** `file#name` of the module's function or constant that line is in */
function topLevelAt(path: string, line: number): string {
  let outline = outlines.get(path);
  if (!outline) {
    const file = ts.createSourceFile(
      path,
      readFileSync(join(PACKAGES, path), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const at = (pos: number) => file.getLineAndCharacterOfPosition(pos).line + 1;
    outline = file.statements.flatMap((node) => {
      const span = [at(node.getStart(file)), at(node.end)] as const;
      if (ts.isFunctionDeclaration(node) && node.name)
        return [[...span, node.name.text] as [number, number, string]];
      return ts.isVariableStatement(node)
        ? node.declarationList.declarations.flatMap((d) =>
            ts.isIdentifier(d.name)
              ? [[...span, d.name.text] as [number, number, string]]
              : [],
          )
        : [];
    });
    outlines.set(path, outline);
  }
  const of = outline.find(([from, to]) => from <= line && line <= to);
  return `${path}#${of?.[2] ?? ""}`;
}

/** What puts a question; a reader of any other name takes an answer another one
 * asked for. */
const ASKS =
  /^(?:\w*Readiness(?:InTime)?|backAtMs|returnToSay|standingFlips|pressBlocked\w+|spellPressBlock\w+|cannotCastIntervalsForSpells|castBlockingAuraAt|aliveReading|\w+Reading)$/;

/** Moved, and with no question on the written rounds: what they lack. */
const NOT_BROUGHT_TO_BEAR: Record<string, string> = {};

describe("登记为问栈的读者真的问了", () => {
  const real = stackProvider();
  afterEach(() => registerStackProvider(real));

  it("手写回合上,每个都在某次提问的调用栈里;没问到的写明缺什么", async () => {
    const asked = new Set<string>();
    const limit = Error.stackTraceLimit;
    const seen = new Set<string>();
    const watch =
      (ask: (...a: never[]) => unknown) =>
      (...a: never[]) => {
        Error.stackTraceLimit = 60;
        const at = new Error().stack ?? "";
        Error.stackTraceLimit = limit;
        // by place, not by name: what asks may be a function another returned
        for (const line of at.split("\n")) {
          if (seen.has(line)) continue;
          seen.add(line);
          const on = /(analysis|desktop)\/src\/([^:?]+)(?:\?[^:]*)?:(\d+)/.exec(line);
          if (on) asked.add(topLevelAt(`${on[1]}/src/${on[2]}`, Number(on[3])));
        }
        return ask(...a);
      };
    // (an unknown takes a card away before what follows is asked: each world
    // brings other readers to ask)
    const answering = (world: StackProvider) =>
      registerStackProvider(
        Object.fromEntries(
          Object.entries(world).map(([k, f]) => [k, watch(f as never)]),
        ) as unknown as StackProvider,
      );
    const back = setActionStack("D", { unknown: "drop" });
    // (what one reader asked and kept is not asked again for the next)
    setCombatMemoEnabledForTest(false);
    try {
      answering(real);
      for (const m of [loadRealMatchFixture(), loadMatchFixture()])
        await productSurface({ ...m, id: `${m.id}~ask` } as never, {
          menus: true,
          stepS: 60,
        });
      const day = AFTER_1215;
      const rounds: Array<[string, StackProvider]> = [
        [writtenRound(day), real],
        [writtenRound(day), inWorld(real, "ready")],
        [writtenRound(day), inWorld(real, "down")],
        [writtenRound(BEFORE_1215, "paladin"), inWorld(real, "ready")],
        [writtenRound(day, "shaman", "havoc"), inWorld(real, "ready")],
      ];
      for (const [i, [rawText, world]] of rounds.entries()) {
        answering(world);
        const { source } = storedRounds(rawText)[0]!;
        await productSurface(
          { ...source, id: `${source.id}~ask${i}` },
          { rawText, menus: true, want: (e) => !/^(inspector|actionReview|cold)/.test(e) },
        );
      }
    } finally {
      setCombatMemoEnabledForTest(true);
      back();
    }
    const moved = new Set(
      [...tableRows()].flatMap(([key, r]) => {
        const [at, , what] = key.split("\t") as [string, string, string];
        return r.verdict === "stack" && ASKS.test(what) ? [at] : [];
      }),
    );
    const silent = [...moved].filter((f) => f && !asked.has(f)).sort();
    expect(silent).toEqual(Object.keys(NOT_BROUGHT_TO_BEAR).sort());
  }, 300_000);
});
