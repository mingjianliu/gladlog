/**
 * `refusalWhy` words the common client refusals (work order 2026-10-14b
 * fix 3): "client reason not translated" stood for 没有目标 / 无效的目标 /
 * 你还不能那么做 / 精华不足 / "Target needs to be in front of you." / "Another
 * action is in progress" on 4 of the 43 kick-eaten rows of the PV382
 * re-eval. The texts are the client's, read off the corpus.
 */
import { describe, expect, it } from "vitest";

import { NOT_READY_REASONS } from "../src/analysis/candidates/shared";
import { controlRejectKindOf } from "../src/context/controlRejectedPresses";
import {
  ITEM_NOT_READY_REASONS,
  OTHER_REFUSAL_REASONS,
  ownerRejectRuns,
  REFUSAL_WHY_WORDS,
  refusalWhy,
  REJECT_REASONS,
  REJECT_WHY_UNWORDED,
  rejectKindOf,
  RUN_TRANSPARENT_REASONS,
} from "../src/context/spellOutcomeLines";
import { CAST_INTERRUPTED_REASONS } from "../src/utils/castCancels";

describe("refusalWhy — the common client refusals", () => {
  it("the re-eval's six texts are worded", () => {
    expect(refusalWhy("没有目标")).toBe("no target");
    expect(refusalWhy("无效的目标")).toBe("invalid target");
    expect(refusalWhy("你还不能那么做")).toBe("can't do that yet");
    expect(refusalWhy("精华不足")).toBe("not enough essence");
    expect(refusalWhy("Target needs to be in front of you.")).toBe(
      "target not in front",
    );
    expect(refusalWhy("Another action is in progress")).toBe(
      "another action in progress",
    );
  });
  it("item not ready yet in every locale, ru and ko included (fact6 F20)", () => {
    for (const t of ITEM_NOT_READY_REASONS)
      expect(refusalWhy(t), t).toBe("item not ready yet");
    expect(ITEM_NOT_READY_REASONS).toContain("Предмет еще не готов.");
    expect(ITEM_NOT_READY_REASONS).toContain("아직 사용할 준비가 안 됐습니다.");
  });
  it("a text none of the tables has stays unworded", () => {
    expect(refusalWhy("No pockets to pick")).toBe(REJECT_WHY_UNWORDED);
    // left out on purpose (the table's header): its meaning is not plain
    // from the string beside "Target needs to be in front of you."
    expect(refusalWhy("You must be in front of your target.")).toBe(
      REJECT_WHY_UNWORDED,
    );
  });
  it("every word is one the gate accepts", () => {
    for (const why of Object.keys(OTHER_REFUSAL_REASONS))
      expect(REFUSAL_WHY_WORDS).toContain(why);
  });
  it("no text is in two tables: the not-ready family and the [REJECTED] kinds keep theirs", () => {
    const rejectTexts = new Set(Object.values(REJECT_REASONS).flat());
    for (const texts of Object.values(OTHER_REFUSAL_REASONS))
      for (const t of texts) {
        expect(NOT_READY_REASONS.has(t)).toBe(false);
        expect(rejectTexts.has(t)).toBe(false);
      }
    const all = Object.values(OTHER_REFUSAL_REASONS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

/**
 * Review work order 04 / L2 (2026-12-28). Forward check on the 890-file
 * corpus (505,668 player SPELL_CAST_FAILED rows, 381 distinct texts): 130
 * texts, 7,188 rows, had no wording. The 54 texts below (3,233 rows) are the
 * ones whose meaning is plain from the string itself; they are worded and
 * nothing else moves with them.
 */
const L2_WORDED: Record<string, readonly string[]> = {
  "a more powerful spell is already active": [
    "A more powerful spell is already active",
    "Ya está activo un hechizo más poderoso",
    "已经有一个更强大的法术在发挥作用",
  ],
  "not enough essence": ["Essence insuffisante", "Nicht genug Essenz"],
  "not enough holy power": ["聖能不足"],
  "not enough energy": ["Pas assez d'énergie"],
  "not enough focus": ["Недостаточно концентрации"],
  "invalid target": ["無效的目標"],
  "can't do that yet": ["Aún no puedes hacer eso", "Это пока невозможно."],
  "you are dead": [
    "You are dead",
    "你死了",
    "你已经死亡",
    "你已死亡",
    "Estás muerta",
    "Вы мертвы.",
    "Ihr seid tot",
    "Vous avez succombé",
  ],
  "target is dead": [
    "Your target is dead",
    "目标已经死亡",
    "Euer Ziel ist tot.",
    "O alvo está morto",
    "你的目標已經死了",
    "Цель мертва.",
  ],
  "must be in stealth": [
    "Must be in Stealth",
    "必须在潜行中",
    "Требуется: Незаметность",
  ],
  "requires combo points": [
    "That ability requires combo points",
    "这个技能需要连击点数",
  ],
  "no path available": [
    "No path available",
    "没有可以行进的路径",
    "Aucun chemin disponible",
    "Kein Pfad verfügbar",
  ],
  "can't do that in an arena": [
    "You can't do that in an arena.",
    "在竞技场内不能那么做。",
    "No puedes hacer eso en una arena.",
    "Vous ne pouvez pas faire ça en arène.",
  ],
  "target is in combat": [
    "Target is in combat",
    "目标正处于战斗状态中",
    "Цель сражается.",
  ],
  "can't do that while invulnerable": [
    "Can't do that while invulnerable",
    "无法在无敌时那样做",
  ],
  "in shapeshift form": [
    "You are in shapeshift form",
    "你正在变形状态下",
    "你處於變身形態",
    "Você está na forma metamorfoseada",
    "지금은 변신 중입니다.",
  ],
  "can't use that on the ground": [
    "Cannot use on the ground",
    "Impossible à utiliser au sol",
    "Das könnt Ihr nicht am Boden benutzen.",
  ],
  "target is friendly": ["Target is friendly", "目標處於友好狀態"],
  "spell not learned": ["Spell not learned"],
};

describe("refusalWhy — the 54 plain texts of the 2026-12-28 forward check (L2)", () => {
  const texts = Object.values(L2_WORDED).flat();
  it("19 wordings, 54 texts, each worded as listed", () => {
    expect(Object.keys(L2_WORDED)).toHaveLength(19);
    expect(texts).toHaveLength(54);
    expect(new Set(texts).size).toBe(54);
    for (const [why, list] of Object.entries(L2_WORDED))
      for (const t of list) expect(refusalWhy(t), t).toBe(why);
  });
  it("words only: none of them is a not-ready, a [REJECTED] kind, a control refusal or a stopped bar", () => {
    for (const t of texts) {
      expect(NOT_READY_REASONS.has(t), t).toBe(false);
      expect(rejectKindOf(t), t).toBeUndefined();
      expect(controlRejectKindOf(t), t).toBeUndefined();
      expect(CAST_INTERRUPTED_REASONS.has(t), t).toBe(false);
    }
  });
  it("the review's row: the reason of the two refused Cyclones (es client) is said, not 'not translated'", () => {
    expect(refusalWhy("Ya está activo un hechizo más poderoso")).toBe(
      "a more powerful spell is already active",
    );
  });
});

describe("a reject run steps over the texts it stepped over before, and no new one (L2)", () => {
  // The set a `[REJECTED]` run steps over was every text of "another action
  // in progress" and of "can't do that yet". Two texts joined the second
  // wording on 2026-12-28 (es, ru) for display only: whether a run should
  // step over them too is a change to how runs are counted, left for a
  // ruling — until then they behave as they did while unworded.
  const OLD_CANT_YET = [
    "You can't do that yet",
    "你还不能那么做",
    "你还不能那么做。",
    "你還不能這麼做",
    "你還不能這麼做。",
    "Vous ne pouvez pas encore faire cela",
    "Das könnt Ihr noch nicht.",
    "Вы пока не можете этого сделать.",
  ];
  const NEW_CANT_YET = ["Aún no puedes hacer eso", "Это пока невозможно."];
  // the nine "another action in progress" texts, as literals: read from the
  // table, a text dropped from it would leave this test green and split a
  // run that used to print (codex l2-r1 P3)
  const ACTION_IN_PROGRESS = [
    "Another action is in progress",
    "另外一个动作正在进行中",
    "另外一個動作正在進行中",
    "Hay otra acción en curso",
    "Une autre action est en cours",
    "Es wird gerade eine andere Aktion ausgeführt.",
    "Outra ação está em andamento",
    "Выполняется другое действие.",
    "다른 행동을 마칠 때까지 기다려야 합니다.",
  ];
  it("the set is the seventeen old texts exactly", () => {
    expect([...RUN_TRANSPARENT_REASONS].sort()).toEqual(
      [...ACTION_IN_PROGRESS, ...OLD_CANT_YET].sort(),
    );
    expect(RUN_TRANSPARENT_REASONS.size).toBe(17);
    for (const t of NEW_CANT_YET) {
      expect(RUN_TRANSPARENT_REASONS.has(t), t).toBe(false);
      expect(OTHER_REFUSAL_REASONS["can't do that yet"]).toContain(t);
    }
  });
  const f = (s: number, reason: string) => ({
    tSeconds: s,
    unitGuid: "Player-O",
    spellId: 5308,
    spellName: "Execute",
    reason,
  });
  // three and three: each half is a run by itself (`REJECT_RUN_MIN`), so a
  // split prints two ×3 and a stepped-over stray prints one ×6 — the first
  // fixture had two and two, where a split printed nothing and the
  // comparison below held between two empty lists (codex l2-r1)
  const around = (stray: string) => [
    f(58.0, "Out of range"),
    f(58.1, "Out of range"),
    f(58.2, "Out of range"),
    f(58.4, stray),
    f(58.5, stray),
    f(58.6, "Out of range"),
    f(58.7, "Out of range"),
    f(58.8, "Out of range"),
  ];
  it.each([...ACTION_IN_PROGRESS, ...OLD_CANT_YET])(
    "%s twice between two halves: one run of six (fact4 D60, unchanged)",
    (stray) => {
      const runs = ownerRejectRuns(around(stray), "Player-O");
      expect(runs.map((r) => r.count)).toEqual([6]);
    },
  );
  it.each(NEW_CANT_YET)(
    "%s twice between two halves: the run ends there, as it did while the text was unworded",
    (stray) => {
      const now = ownerRejectRuns(around(stray), "Player-O");
      const unworded = ownerRejectRuns(
        around("No pockets to pick"),
        "Player-O",
      );
      expect(now.map((r) => [r.fromSeconds, r.toSeconds, r.count])).toEqual(
        unworded.map((r) => [r.fromSeconds, r.toSeconds, r.count]),
      );
      expect(now.map((r) => r.count)).toEqual([3, 3]);
    },
  );
});
