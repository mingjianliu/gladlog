// #271 A1: only remove the unsupported trinket exclusivity claim in the
// coach and findings fixtures. The other golden lines stay pinned.
// Spec 2026-11-23 §7 (UI language): under zh settings every prompt is byte for
// byte what it was before the i18n work. The goldens in
// fixtures/zh-prompt-golden/ were written by running this same capture at
// 4f59acca5 (the commit before Task 1; settings key `aiLanguage: "zh"` there,
// `language: "zh"` here) — never regenerate them from a later commit, or the
// test stops proving anything.
// One sentence of the KILL ATTEMPTS legend was edited in place in two
// goldens (findings.user, coach.user) by pipeline T235 (rulings R98 + R115:
// "…is named beside it, and so is an external, …") — the same edit the
// producer got, nothing regenerated.
// The loadout's ownership note got the same treatment from pipeline T254
// (ruling R107: "…or a defensive or a silence every player of that spec owns
// without a talent").
// Pipeline T490 / T507 (user rulings R125 / R131 / R132, 2026-12-03): the
// fixture's 3v3 round has a friendly death at 1:24 that was not traded,
// 6 s before its log ends, so the analysed round — and each of the three
// user prompts — now ends there. This one time the three `*.user.txt`
// goldens were re-captured, since the producer's change is the removal of
// every line after the cut: findings.user / coach.user 37 lines out, 22 in;
// window.user 16 / 16 (Duration 1:24, [MATCH END] with its note, the
// legend's round-end sentence, `still … when the round ended` spans, the
// header sections that count to the end). The three system prompts are
// untouched. The i18n guarantee is what the next change must keep.
// The round-end legend's trade clause was then edited in place in two
// goldens (findings.user, coach.user) by ruling R145: ", read to its second
// death" out of the parenthesis — the same edit the producer got.
// Pipeline T320 edited the `(cheat-death proc)` legends the same way (the
// [ENEMY DEF] one and the [PROC] one now name the table's talents, and "names
// the three procs" became "names the procs"): the producer's edit, in place.
// Pipeline T445 (GH #225 R4, user ruling 2026-12-02) added one legend entry,
// `[HEALER EXPOSURE] \`Critical / High / Moderate / Low burst\` = …`, to the
// two goldens that carry the legend (findings.user, coach.user): the
// producer's two lines inserted in place at bundle 1's assembly.
// Pipeline T483 added the `[pressed while unseen]` legend entry (two lines)
// and the fixture's one unseen press, `0:13 [PRESS] … Sprint (60s cd)
// [pressed while unseen]`, to the same two goldens: inserted in place at
// bundle 1's assembly, nothing regenerated.
// Pipeline T569 (GH #262, user ruling 2026-12-08: the coach chat produces its
// analysis steps) appended the analysis-block instruction after the question
// in coach.user — the producer's four lines (coachChatAnalysis.ts
// ANALYSIS_BLOCK_INSTRUCTION, the same text in both languages), added in
// place; nothing else in that golden moved.
//
// Pipeline T650 (T522's fold for every short last [HEALING] bucket) edited
// the same two goldens in place: the [HEALING] legend's fold sentence (the
// producer's five lines) and the fixture's Power Infusion block, whose
// `15–15.001s` tail now folds into `10–15.001s` — nothing else regenerated.
//
// Advice repair 02 (2026-12-26) edited two goldens in place, the producer's
// own text and nothing regenerated: the reading note under `DEATHS WITH
// MISSED OPTIONS` (findings.user, coach.user), and in findings.user the
// external-unused legend's ledger wording, that event's decision-evidence
// line with its header, and the final check with its one sentence — four
// lines the fixture's external-unused event had no evidence for before.
//
// Advice repair 02 (C9) added the [RES] legend line saying that READY is a
// cooldown reading (`RES_READY_SCOPE_LEGEND`) to findings.user and
// coach.user — one line added in each, nothing regenerated.
// The same repair's legend for a death line's `(Unused: X)`
// (`DEATH_UNUSED_LEGEND`) is one more line added in each, the same way.
// Its PEEL OPTIONS header (`PEEL_SECTION_HEADER`) is one line changed in
// each.
//
// One fixture (real-match-sample, with one injected death so it yields
// candidates — it is trimmed to 90 s and has no player death) feeds all three
// paths through the real services, with a stub model client that records what
// it is sent:
// - findings: the analysis service's run() (system instruction + user prompt);
// - window: analyzeWindow() on the renderer-built window request;
// - coach: the coach chat's seeding turn (system instruction with the
//   Markdown clause + seed prompt).
// Pipeline T638 (ruling R195, 2026-12-08) edited the [PRESS] legend's
// haste sentence in place in two goldens (findings.user, coach.user): the
// note stands where the log gives no haste rating — the producer's edit,
// nothing regenerated.
// FIX-CLOAK (user ruling C, 2026-12-27) edited the same two goldens in place:
// the fixture's one Cloak of Shadows line carries its new label, the
// `immune to magic` legend no longer lists the Cloak, and the label's own six
// legend lines follow it — nothing regenerated.
//
// Advice repair 02, review 11 of 16d603258 (2026-12-27): three legend
// sentences reworded in place in the same two goldens — the [RES] READY
// scope line no longer spells the no-mana tag, the [DEATH] `(Unused: X)`
// legend makes no claim about presses, and PEEL OPTIONS' `usable N s`
// sentence. No line added or removed.
//
// Question 20, option B (user ruling 2026-12-27): the [ROOT] legend's
// "for the stated seconds" became "in the stated sampled seconds", edited
// in place in the same two goldens (the fixture has no [ROOT] line, so the
// `in N sampled seconds` legend line is not printed).
//
// Advice repair 03 (C12, 2026-12-27): the fixture's [CC BROKEN] line carries
// `… of CC wasted`, so the figure's new legend line is printed — added in
// place to the same two goldens, after the `(Unused: X)` legend.
//
// Advice repair 03 (C13, 2026-12-27): the fixture has [DMG SPIKE] lines with
// the CC-cover note and a burst-anchored KILL ATTEMPTS row, so their two new
// legend lines are printed — added in place to the same two goldens (after
// the `Ns of CC wasted` legend; after the Burrow / Vanish legend).
//
// Advice repair 03 (C16, 2026-12-28): the perspective note under the legend
// (`(You are the … in this match …)`) now gives the owner's label and says
// which lines carry [YOU] — changed in place in the same two goldens.
//
// Refused-press visibility (2026-12-30): the fixture has no raw stream, so
// whether the owner's refused presses can be read is unknown, and the log
// owner's roster line says so — ` refused_presses="unknown"` added in place to
// the goldens that carry the line, nothing regenerated. The one-line legend
// that explains the attribute (`REFUSED_PRESSES_LEGEND`) went in above that
// line the same way.
//
// User ruling 2026-12-31 ("not pressed" → "no successful cast logged"): in
// the same two goldens `Absent = not pressed.` reworded in place and
// `KIT_UNUSED_LEGEND` added above the refused-presses legend — nothing else.
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { createAnalysisService } from "../src/main/analysis";
import { createCoachChatService } from "../src/main/coachChat";
import {
  buildAnalysisInput,
  buildWindowAnalysisRequest,
} from "../src/renderer/src/report/derive/analysisInput";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

// Advice repair 02 / 03 (2026-12-28): three legends edited in place in two
// goldens (findings.user, coach.user), the same edits the producer got and
// nothing regenerated — `[PRESS] lasts Ns` reads as the listed length, not a
// measurement (one row became two); a `[DMG SPIKE]` row for `in Ns` /
// `k DPS`; four `[HEALER EXPOSURE]` rows for `IN LoS:` / `LoS break`.
const GOLDEN_DIR = join(__dirname, "fixtures/zh-prompt-golden");
const ZH_SETTINGS = { language: "zh" as const };

type Sent = {
  system?: string;
  messages: Array<{ role: string; content: string }>;
};

/** The real fixture with a death injected for the player who took the most
 * damage, at their last damage taken (same transform as
 * report.deathrecap.test.tsx) — without it the fixture has no candidates and
 * run() never calls the model. */
function fixtureWithDeath(): ReturnType<typeof loadRealMatchFixture> {
  const m = loadRealMatchFixture();
  const players = Object.values(m.units).filter(
    (u) =>
      u.kind === "Player" && (u as { damageIn?: unknown[] }).damageIn?.length,
  ) as unknown as Array<{
    id: string;
    name: string;
    damageIn: Array<{ timestamp: number }>;
    deaths: Array<Record<string, unknown>>;
  }>;
  players.sort((a, b) => b.damageIn.length - a.damageIn.length);
  const victim = players[0]!;
  victim.deaths.push({
    timestamp: Math.max(...victim.damageIn.map((d) => d.timestamp)),
    eventName: "UNIT_DIED",
    spellId: 0,
    spellName: "",
    srcId: "",
    srcName: "",
    destId: victim.id,
    destName: victim.name,
    unconscious: false,
  });
  return m;
}

/** Golden name → text sent to the model, for the three zh paths. */
async function captureZhPrompts(): Promise<Record<string, string>> {
  const source = fixtureWithDeath();
  const input = buildAnalysisInput(source, "golden-1");
  if (!input) throw new Error("fixture built no analysis input");
  const out: Record<string, string> = {};
  const record = (name: string, p: Sent) => {
    out[`${name}.system.txt`] = p.system ?? "";
    out[`${name}.user.txt`] = p.messages[0]!.content;
  };

  // findings (run)
  {
    const sent: Sent[] = [];
    const s = createAnalysisService({
      getSettings: () => ({
        anthropicApiKey: "k",
        wowDirectory: null,
        ...ZH_SETTINGS,
      }),
      clientFactory: () => ({
        async *stream(p: Sent) {
          sent.push(p);
          yield { delta: "[]" };
        },
      }),
      matchesDir: mkdtempSync(join(tmpdir(), "gl-zh-golden-run-")),
      emit: () => {},
    });
    await s.run(input as never);
    record("findings", sent[0]!);
  }

  // window (analyzeWindow on the renderer-built request)
  {
    const req = buildWindowAnalysisRequest(source, 0, 90);
    if (!req) throw new Error("fixture built no window request");
    const sent: Sent[] = [];
    const s = createAnalysisService({
      getSettings: () => ({
        anthropicApiKey: "k",
        wowDirectory: null,
        ...ZH_SETTINGS,
      }),
      clientFactory: () => ({
        async *stream(p: Sent) {
          sent.push(p);
          yield { delta: "[]" };
        },
      }),
      matchesDir: mkdtempSync(join(tmpdir(), "gl-zh-golden-win-")),
      emit: () => {},
    });
    await s.analyzeWindow({
      matchId: "golden-1",
      ...req,
      contentLang: "zh",
    } as never);
    record("window", sent[0]!);
  }

  // coach chat seeding turn
  {
    const sent: Sent[] = [];
    const svc = createCoachChatService({
      getSettings: () => ({
        aiBackend: "claudeCli" as const,
        aiBackendCommand: null,
        ...ZH_SETTINGS,
      }),
      matchesDir: mkdtempSync(join(tmpdir(), "gl-zh-golden-chat-")),
      seedClient: (() => ({
        async *stream(p: Sent & { sessionIdHint?: string }) {
          sent.push(p);
          yield { delta: "ok" };
          yield { sessionId: p.sessionIdHint ?? "sid" };
        },
      })) as never,
    });
    await svc.send({
      matchId: "golden-1",
      question: "我这场为什么输了?",
      lang: "zh",
      seed: {
        richContext: input.richContext,
        spec: input.spec,
        ownerName: input.ownerName,
        findingsSummary: "1. [high] survival: Death at 0:30",
      },
    });
    record("coach", sent[0]!);
  }
  return out;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("zh prompt 金样:与 i18n 之前(4f59acca5)逐字节相同(spec §7)", () => {
  it("findings / 选段 / 问教练 的系统指令与用户 prompt 与金样逐字节一致", async () => {
    const now = await captureZhPrompts();
    const goldenNames = readdirSync(GOLDEN_DIR)
      .filter((f) => f.endsWith(".txt"))
      .sort();
    expect(Object.keys(now).sort()).toEqual(goldenNames);
    for (const name of goldenNames) {
      const golden = readFileSync(join(GOLDEN_DIR, name), "utf8");
      // compare lengths first so a mismatch names the file without dumping
      // tens of kilobytes
      expect({ name, length: now[name]!.length }).toEqual({
        name,
        length: golden.length,
      });
      expect(now[name] === golden, name).toBe(true);
    }
    // the capture is not vacuous: zh instruction present, real context sent
    expect(now["findings.system.txt"]).toContain("Simplified Chinese");
    expect(now["coach.system.txt"]).toContain("Markdown");
    expect(now["window.user.txt"]).toContain("SELECTED WINDOW");
    expect(now["findings.user.txt"].length).toBeGreaterThan(5000);
  });
});
