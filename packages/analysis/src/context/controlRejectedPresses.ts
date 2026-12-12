/**
 * The log owner's major-cooldown presses the game refused BECAUSE they were
 * controlled or silenced, stated on the control's own line (FT-T16, user
 * decision D13 = option 1d, 2026-10-10: "attach to the existing CC line, add
 * no line"):
 *
 *   0:20  [CC ON TEAM]   1(DPriest) ← Rake (by 3(FDruid)) | 6s … | pressed during it: Fade ×15, Psychic Scream ×4
 *
 * 6062daf2 (the decision's example): a Discipline Priest stunned for 6 s
 * pressed Fade 15 times and Psychic Scream 4 times into the stun, and the
 * prompt said only that the Scream came "7.0 s" after the burst.
 *
 * What is read: `SPELL_CAST_FAILED` rows of the raw stream (`rawStreams.ts` —
 * the reader of `[REJECTED]` and of cd-hoarded's `attempted`). Only the log's
 * recorder has such rows, so no other player ever gets the note. The
 * `[REJECTED]` line family (ruling 2026-09-26: range / movement / line of
 * sight, outside control) is unchanged and reads none of this.
 *
 * What is NOT read: a press refused as "not ready" (own cooldown / GCD —
 * `NOT_READY_REASONS`, 72–78 % of all refused presses, key repeat for the most
 * part) and any reason outside the table below.
 */
import { type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { SECOND_STAGE_PRESSES } from "../data/secondStagePresses";
import {
  cdIsProcOnly,
  isPressOfCooldown,
  talentReplacementsOf,
} from "../utils/cooldowns";
import type { CastFailedEvent } from "../utils/rawStreams";
import { unitLogEpochMs } from "../utils/talents";

/** `control` = a loss of control (stun, fear, incapacitate, polymorph,
 *  banish, …), stated on `[CC ON TEAM]`; `silence` = stated on `[SILENCE]`
 *  (a silence never renders as `[CC ON TEAM]`). */
export type ControlRejectKind = "control" | "silence";

/**
 * SPELL_CAST_FAILED reason texts that say "you are controlled" / "you are
 * silenced", for every client locale the corpus carries. The texts are the
 * client's own strings, copied from the logs — not translations.
 *
 * Hand table of STRINGS (no spell id in it, so `curatedIdRegistry` — spell
 * ids only — cannot hold it). Forward check (Curated-List Completeness Rule,
 * 2026-10-10): every SPELL_CAST_FAILED reason on 665 raw files (the 605-file
 * new-season capture + the 60 re-evaluation rounds), 344,045 rows, 340
 * distinct texts, each one read and classed. In the table: 105 texts, 32,459
 * rows (control 95 texts / 29,862 rows, silence 10 / 2,597), every one of
 * them seen in those files. Every other text is another class —
 * not ready, range / movement / line of sight (`REJECT_REASONS`), interrupted,
 * resource, target, weapon, facing, stealth / form / combat state — or one of
 * these, read and left out on purpose:
 *
 *  - "Can't do that while invulnerable" (155) / "无法在无敌时那样做" (3): the
 *    player's own immunity (Ice Block), not a control.
 *  - "Can't use that ability while pacified" (51) / "不能在平靜狀態使用這個能力"
 *    (2): a pacify is on no `[CC ON TEAM]` / `[SILENCE]` line.
 *  - "You are unable to move" (174) / "你无法移动" (26): a root — only movement
 *    abilities are refused, and a root is no `[CC ON TEAM]` line.
 *  - "You can't do that right now." (1,171) and its de / fr / ko forms (36),
 *    "You can't take actions right now." (1): no cause stated.
 *  - "지금은 몸을 제대로 가눌 수 없습니다." (4, one file): probably the ko "not in
 *    control of your actions"; not confirmed against the client strings.
 *
 * it-IT has no press in those files and is not listed. A text missing here
 * only loses a note (the press is not stated); it can never state a false one.
 *
 * Pipeline T560 (GH #268 J2, a8755977 D3): the de-DE charm text "Das geht
 * nicht, während Euer Status 'betört' ist." was in none of those files — a
 * de-DE owner's two presses under Mind Control 605 lost their `pressed
 * during it:` clause. Added from that log's rows. The forward check re-run
 * over 605 + 1215 (eval-private `pipeline/remote-jobs/T560-count.result`;
 * `t560ReasonScan`: every SPELL_CAST_FAILED text in no reason table, with
 * the control mechanic up on the presser when exactly one was) found none
 * missing on the 605 and 14 on the 1215. Each control text sat on one
 * mechanic in all of its single-control rows; the zh-TW silence text (a
 * kind, no mechanic) sat on 17 in five and on 5 in one, the control up with
 * the silence. By text: es banished (94) / horrified (45) / incapacitated
 * (16), zh-TW banished (68) / frozen (27) / silenced (5), fr banished (66) /
 * charmed (10) / sapped (6) / possessed (4), de asleep (45) / incapacitated
 * (21) / disoriented (18), ru asleep (9). Codex 85-tk-L11-T560-1b #2 found
 * two fr texts still missing: "réduit(e) au silence" (no single hard-control
 * row, a silence is none) and "horrifié(e)" (in the check's output, one row
 * on 24, and passed over when the 14 were taken), both added. The forward
 * check per round is
 * scan5/t560 (`controlReasonOffTable`: a refused press under one control
 * mechanic whose text is in no reason table).
 */
export const CONTROL_REJECT_REASONS: Readonly<
  Record<ControlRejectKind, readonly string[]>
> = {
  control: [
    // en — "Can't do that while <mechanic>", plus the three older forms
    "Can't do that while stunned",
    "Can't do that while fleeing",
    "Can't do that while disoriented",
    "Can't do that while frozen", // Freezing Trap, Ring of Frost
    "Can't do that while polymorphed",
    "Can't do that while banished", // Cyclone
    "Can't do that while incapacitated",
    "Can't do that while horrified",
    "Can't do that while sapped",
    "Can't do that while asleep",
    "Can't do that while charmed",
    "Can't do that while confused",
    "You are not in control of your actions",
    "You are possessed",
    // zh-CN
    "无法在昏迷时那样做",
    "无法在逃跑时那样做",
    "无法在迷惑时那样做",
    "无法在变形时那样做",
    "无法在冻结时那样做",
    "无法在放逐时那样做",
    "无法在瘫痪时那样做",
    "无法在沉睡时那样做",
    "无法在惊骇时那样做",
    "无法在闷棍时那样做",
    "无法在魅惑时那样做",
    "不能在昏迷状态实施该动作",
    "无法在逃跑状态下那样做",
    "无法在混乱状态下那样做",
    "你无法控制你自己的动作",
    "你被占据了",
    // zh-TW
    "無法在昏迷狀態下這麼做",
    "無法在逃跑狀態下這麼做",
    "無法在困惑狀態下這麼做",
    "無法在恐懼狀態下這麼做",
    "無法在沉睡狀態下這麼做",
    "無法在變形狀態下這麼做",
    "無法在癱瘓狀態下這麼做",
    "不能在昏迷狀態執行該動作",
    "無法在逃跑狀態下那樣做",
    "無法在放逐狀態下這麼做", // T560
    "無法在冰凍狀態下這麼做", // T560
    // ko
    "기절 중에는 불가능합니다.",
    "도망 중에는 불가능합니다.",
    "얼어 붙음 중에는 불가능합니다.",
    "수면 중에는 불가능합니다.",
    "행동 불가 중에는 불가능합니다.",
    "방향 감각 상실 중에는 불가능합니다.",
    "의식 불명 중에는 불가능합니다.",
    "극심한 공포 중에는 불가능합니다.",
    // es
    "No puedes hacer eso mientras estás aturdido",
    "No puedes hacer eso mientras estás huyendo",
    "No puedes hacer eso mientras estás polimorfado",
    "No puedes hacer eso mientras estás embelesado",
    "No puedes hacer eso mientras estás congelado",
    "No puedes hacer eso mientras estás aporreado",
    "No puedes hacer eso mientras estás desorientado",
    "No puedes hacer eso mientras estás confundido",
    "No puedes hacer eso durante el embelesamiento",
    "No puedes hacer eso mientras estás desterrado", // T560
    "No puedes hacer eso mientras estás horrorizado", // T560
    "No puedes hacer eso mientras estás incapacitado", // T560
    "No controlas tus acciones",
    "Te han poseído",
    // fr
    "Impossible lorsque vous êtes étourdi(e)",
    "Impossible lorsque vous êtes métamorphosé(e)",
    "Impossible lorsque vous êtes endormi(e)",
    "Impossible lorsque vous êtes en fuite",
    "Impossible en fuite", // T560 (batch review 85-WSL-B293-2 #4, 820bc81e)
    "Impossible lorsque vous êtes désorienté(e)",
    "Impossible lorsque vous êtes stupéfié(e)",
    "Impossible lorsque vous êtes gelé(e)",
    "Impossible quand étourdi(e)",
    "Impossible sous Confusion",
    "Impossible lorsque vous êtes banni(e)", // T560
    "Impossible lorsque vous êtes charmé(e)", // T560
    "Impossible lorsque vous êtes assommé(e)", // T560
    "Quelque chose vous possède", // T560
    "Impossible lorsque vous êtes horrifié(e)", // T560 (codex -1b #2)
    // de
    "Das geht nicht, während Euer Status 'betäubt' ist.",
    "Das geht nicht, während Euer Status 'verbannt' ist.",
    "Das geht nicht, während Euer Status 'verwandelt' ist.",
    "Das geht nicht, während Euer Status 'eingefroren' ist.",
    "Das geht nicht, während Euer Status 'fliehend' ist.",
    "Das geht nicht, während Euer Status 'ausgeschaltet' ist.",
    "Das geht nicht, während Euer Status 'betört' ist.", // charmed (T560)
    "Das geht nicht, während Euer Status 'in Schlaf versetzt' ist.", // T560
    "Das geht nicht, während Euer Status 'handlungsunfähig' ist.", // T560
    "Das geht nicht, während Euer Status 'desorientiert' ist.", // T560
    "Das ist im betäubten Zustand nicht möglich.",
    "Ihr seid nicht für Eure Handlungen verantwortlich.",
    // ru
    "Действие невозможно. Причина: оглушение.",
    "Действие невозможно. Причина: паника.",
    "Действие невозможно. Причина: превращение.",
    "Действие невозможно. Причина: изгнание.",
    "Действие невозможно. Причина: ужас.",
    "Действие невозможно. Причина: дезориентация.",
    "Действие невозможно. Причина: паралич.",
    "Действие невозможно. Причина: ошеломление.",
    "Вы оглушены и не можете этого сделать.",
    "Вы в замешательстве и не можете этого сделать.",
    "Вы не можете контролировать свои действия.",
    "Действие невозможно. Причина: сон.", // T560
    // pt
    "Você não pode fazer isto enquanto estiver atordoado",
    "Você não pode fazer isto enquanto estiver fugindo",
    "Você não pode fazer isto enquanto estiver desnorteado",
    "Você não pode fazer isto enquanto estiver congelado",
    "Você não pode fazer isto enquanto estiver incapacitado",
    "Você não pode fazer isto enquanto estiver enfeitiçado",
    "Você não pode fazer isso quando está fugindo",
    "Você não controla suas ações",
    "Você está possuído",
  ],
  silence: [
    "Can't do that while silenced",
    "无法在沉默时那样做",
    "不能在沉默状态中实施该动作",
    "不能在沉默狀態中執行該動作",
    "無法在沉默狀態下這麼做", // T560
    "침묵 중에는 불가능합니다.",
    "No puedes hacer eso mientras estás silenciado",
    "Impossible lorsque réduit au silence",
    // 1215 2c8867a8: Deep Breath ×2 under Garrote – Silence (codex -1b #2;
    // 57 rows in 3 downloaded files)
    "Impossible lorsque vous êtes réduit(e) au silence", // T560
    "Das geht nicht, während Euer Status 'zum Schweigen gebracht' ist.",
    "Das geht nicht, wenn Ihr zum Schweigen gebracht wurdet.",
    "Действие невозможно. Причина: немота.",
  ],
};

const KIND_OF = new Map<string, ControlRejectKind>(
  (
    Object.entries(CONTROL_REJECT_REASONS) as [
      ControlRejectKind,
      readonly string[],
    ][]
  ).flatMap(([k, texts]) => texts.map((t) => [t, k] as const)),
);

/**
 * fact1215 R10 (2026-10-18): the control MECHANIC (DB2 SpellMechanic) a
 * `control` reason names — read off the corpus, not translated: on the
 * 605-file capture, every refused press with a `control` reason at which the
 * presser had exactly one hard-CC aura up, tallied by that aura's mechanic
 * (`ccMechanicOf`; eval-private fix/scripts/rejectMechanicProbe.mts). Each
 * text below sat on one mechanic in ≥ 98 % of its rows (stunned 8,983 of
 * 9,056 → 12; fleeing 2,877 of 2,883 → 5; the rest 100 % or within 1–2
 * rows). A text the corpus gave no single-control row for, or that names no
 * mechanic ("You are not in control of your actions", "You are possessed"
 * aside), is absent: its press keeps the earliest-start reading.
 */
export const CONTROL_REJECT_MECHANIC: Readonly<Record<string, number>> = {
  // 12 stunned
  "Can't do that while stunned": 12,
  无法在昏迷时那样做: 12,
  無法在昏迷狀態下這麼做: 12,
  "기절 중에는 불가능합니다.": 12,
  "No puedes hacer eso mientras estás aturdido": 12,
  "Impossible lorsque vous êtes étourdi(e)": 12,
  "Das geht nicht, während Euer Status 'betäubt' ist.": 12,
  "Действие невозможно. Причина: оглушение.": 12,
  "Você não pode fazer isto enquanto estiver atordoado": 12,
  // 5 fleeing
  "Can't do that while fleeing": 5,
  无法在逃跑时那样做: 5,
  無法在逃跑狀態下這麼做: 5,
  "도망 중에는 불가능합니다.": 5,
  "No puedes hacer eso mientras estás huyendo": 5,
  "Impossible lorsque vous êtes en fuite": 5,
  "Impossible en fuite": 5,
  "Das geht nicht, während Euer Status 'fliehend' ist.": 5,
  "Действие невозможно. Причина: паника.": 5,
  "Você não pode fazer isto enquanto estiver fugindo": 5,
  // 24 horrified (zh-TW 恐懼 is horror, 4 of 4)
  "Can't do that while horrified": 24,
  无法在惊骇时那样做: 24,
  無法在恐懼狀態下這麼做: 24,
  "Действие невозможно. Причина: ужас.": 24,
  "No puedes hacer eso mientras estás horrorizado": 24, // T560
  // 1215 820bc81e: Echo refused under horror, its one row (codex -1b #2)
  "Impossible lorsque vous êtes horrifié(e)": 24, // T560
  // 2 disoriented
  "Can't do that while disoriented": 2,
  无法在迷惑时那样做: 2,
  無法在困惑狀態下這麼做: 2,
  "방향 감각 상실 중에는 불가능합니다.": 2,
  "No puedes hacer eso mientras estás desorientado": 2,
  "Impossible lorsque vous êtes désorienté(e)": 2,
  "Действие невозможно. Причина: дезориентация.": 2,
  "Das geht nicht, während Euer Status 'desorientiert' ist.": 2, // T560
  "Você não pode fazer isto enquanto estiver desnorteado": 2,
  // 17 polymorphed
  "Can't do that while polymorphed": 17,
  无法在变形时那样做: 17,
  "Impossible lorsque vous êtes métamorphosé(e)": 17,
  "Das geht nicht, während Euer Status 'verwandelt' ist.": 17,
  "Действие невозможно. Причина: превращение.": 17,
  // 13 frozen
  "Can't do that while frozen": 13,
  无法在冻结时那样做: 13,
  "얼어 붙음 중에는 불가능합니다.": 13,
  "Impossible lorsque vous êtes gelé(e)": 13,
  "Das geht nicht, während Euer Status 'eingefroren' ist.": 13,
  無法在冰凍狀態下這麼做: 13, // T560
  "Você não pode fazer isto enquanto estiver congelado": 13,
  // 14 incapacitated
  "Can't do that while incapacitated": 14,
  无法在瘫痪时那样做: 14,
  "행동 불가 중에는 불가능합니다.": 14,
  "Impossible lorsque vous êtes stupéfié(e)": 14,
  "Действие невозможно. Причина: паралич.": 14,
  "No puedes hacer eso mientras estás incapacitado": 14, // T560
  "Das geht nicht, während Euer Status 'handlungsunfähig' ist.": 14, // T560
  "Você não pode fazer isto enquanto estiver incapacitado": 14,
  // 18 banished (Cyclone)
  "Can't do that while banished": 18,
  无法在放逐时那样做: 18,
  "Das geht nicht, während Euer Status 'verbannt' ist.": 18,
  "Действие невозможно. Причина: изгнание.": 18,
  "No puedes hacer eso mientras estás desterrado": 18, // T560
  無法在放逐狀態下這麼做: 18, // T560
  "Impossible lorsque vous êtes banni(e)": 18, // T560
  // 30 sapped
  "Can't do that while sapped": 30,
  无法在闷棍时那样做: 30,
  "No puedes hacer eso mientras estás aporreado": 30,
  "Das geht nicht, während Euer Status 'ausgeschaltet' ist.": 30,
  "의식 불명 중에는 불가능합니다.": 30,
  "Impossible lorsque vous êtes assommé(e)": 30, // T560
  // 10 asleep
  "Can't do that while asleep": 10,
  无法在沉睡时那样做: 10,
  無法在沉睡狀態下這麼做: 10,
  "수면 중에는 불가능합니다.": 10,
  "Impossible lorsque vous êtes endormi(e)": 10,
  "Das geht nicht, während Euer Status 'in Schlaf versetzt' ist.": 10, // T560
  "Действие невозможно. Причина: сон.": 10, // T560
  // 1 charmed / possessed
  "Can't do that while charmed": 1,
  无法在魅惑时那样做: 1,
  "No puedes hacer eso mientras estás embelesado": 1,
  "Você não pode fazer isto enquanto estiver enfeitiçado": 1,
  // a8755977 (T560): both rows under Mind Control 605
  "Das geht nicht, während Euer Status 'betört' ist.": 1,
  "Impossible lorsque vous êtes charmé(e)": 1, // T560
  "Quelque chose vous possède": 1, // T560
  "You are possessed": 1,
  你被占据了: 1,
};

/** The kind of control a SPELL_CAST_FAILED reason states, if it states one. */
export function controlRejectKindOf(
  reason: string,
): ControlRejectKind | undefined {
  return KIND_OF.get(reason);
}

/** What a line says of a press refused for a reason of that kind — the twin
 *  of `REJECT_WHY` for the two kinds this table holds (kick-eaten `postKick`,
 *  `refusalWhy`). */
export const CONTROL_REJECT_WHY: Readonly<Record<ControlRejectKind, string>> = {
  control: "under crowd control",
  silence: "silenced",
};

export interface IPressedDuringControl {
  spellId: string;
  /** the cooldown's name as the owner's `<cooldowns>` kit prints it */
  spellName: string;
  count: number;
  firstSeconds: number;
  /** a refused row of it was a same-button second stage
   *  (`SECOND_STAGE_PRESSES`): the item carries `SECOND_STAGE_MACRO_NOTE` */
  secondStage?: boolean;
}

/** A rendered control on the owner: `[fromSeconds, toSeconds]`,
 *  match-relative (the clock of `castFailed`). */
export interface IControlWindow {
  fromSeconds: number;
  toSeconds: number;
}

/** Spell id → name of the owner's cooldown ledger (the `<cooldowns>` kit),
 *  without the entries that have no button (`cdIsProcOnly`: the kit prints
 *  them `[PASSIVE]`). What a `pressed during it:` clause may name — the
 *  decision is about major cooldowns, not every button. */
export function ownerControlPressKit(
  ownerCDs: ReadonlyArray<{
    spellId: string;
    spellName: string;
    isProcOnly?: boolean;
  }>,
): Map<string, string> {
  return new Map(
    ownerCDs
      .filter((cd) => !cdIsProcOnly(cd))
      .map((cd) => [cd.spellId, cd.spellName] as const),
  );
}

/**
 * Per rendered control (`windows`, read through `spanOf`), the owner's kit
 * cooldowns pressed inside it and refused for a reason of `kind`, in order of
 * first press.
 *
 *  - a press belongs to ONE window (two controls overlapping do not both
 *    claim it): the earliest-started one that holds it AND whose control is
 *    the mechanic the refusal names (`CONTROL_REJECT_MECHANIC` against
 *    `mechanicOf`, fact1215 R10 — 09dda3c6: a "can't do that while
 *    polymorphed" press inside Asphyxiate and Polymorph went to Asphyxiate,
 *    the earlier one); a reason that names no mechanic, or no holding window
 *    of it, keeps the earliest-started holding window. Bounds are inclusive,
 *    compared in whole milliseconds, the log's own grid.
 *  - no count threshold: one refused press of a save is the fact.
 *
 * A press outside every window (a control with no line — a zero-length one, a
 * pacify) is stated nowhere.
 */
export function ownerPressesRejectedDuring<W>(
  castFailed: readonly CastFailedEvent[],
  owner: ICombatUnit,
  kit: ReadonlyMap<string, string>,
  kind: ControlRejectKind,
  windows: readonly W[],
  spanOf: (w: W) => IControlWindow,
  /** the window's control mechanic (DB2 SpellMechanic); absent = unknown */
  mechanicOf?: (w: W) => number | undefined,
): Map<W, IPressedDuringControl[]> {
  const out = new Map<W, IPressedDuringControl[]>();
  if (windows.length === 0 || kit.size === 0) return out;
  const ownerId = owner.id;
  const ms = (s: number) => Math.round(s * 1000);
  const ordered = windows
    .map((w) => {
      const span = spanOf(w);
      return { w, fromMs: ms(span.fromSeconds), toMs: ms(span.toSeconds) };
    })
    .sort((a, b) => a.fromMs - b.fromMs);
  // a kit cooldown's press as the ledger reads one (`isPressOfCooldown`, the
  // kit's `[UNUSED — pressed N×, refused: …]` reading too): its own id, its
  // canonical id, a talent's pressable replacement, or a same-named variant
  // with a cooldown of its own — a refused press logs the button's own id,
  // which for a variant is not the ledger's (Stasis, Alter Time, Imprison,
  // Stampeding Roar, Lay on Hands …). A same-named triggered sub-spell with
  // no cooldown is no press (T99, fact13 D18: The Hunt's impact 370966
  // refused while stunned, its button 370965 had gone out). A same-button
  // second stage (`SECOND_STAGE_PRESSES`: Alter Time 342247, Stasis 370564)
  // is its first stage's press (T99, user ruling R45).
  const replacements = talentReplacementsOf(owner);
  // the round's date, once (a variant's alias is dated)
  const logEpochMs = unitLogEpochMs(owner);
  const kitEntries = [...kit];
  const kitNameOf = (h: CastFailedEvent): string | undefined => {
    const refused = String(h.spellId);
    // a same-button second stage (Alter Time's return, Stasis' release) is a
    // press of its first stage's cooldown (T99, user ruling R45)
    const id = SECOND_STAGE_PRESSES.get(refused)?.firstStageId ?? refused;
    const own = kit.get(id);
    if (own !== undefined) return own;
    const row = {
      spellId: id,
      logLine: { event: LogEvent.SPELL_CAST_SUCCESS, timestamp: logEpochMs },
    };
    return kitEntries.find(([cdId, cdName]) =>
      isPressOfCooldown(row, cdId, cdName, replacements, owner),
    )?.[1];
  };
  const hits = castFailed
    .filter(
      (h) =>
        h.unitGuid === ownerId &&
        kitNameOf(h) !== undefined &&
        KIND_OF.get(h.reason) === kind,
    )
    .sort((a, b) => a.tSeconds - b.tSeconds);
  for (const h of hits) {
    const t = ms(h.tSeconds);
    const holding = ordered.filter((x) => x.fromMs <= t && t <= x.toMs);
    const named = CONTROL_REJECT_MECHANIC[h.reason];
    const held =
      (named !== undefined && mechanicOf
        ? holding.find((x) => mechanicOf(x.w) === named)
        : undefined) ?? holding[0];
    if (!held) continue;
    const id = String(h.spellId);
    const spellName = kitNameOf(h)!;
    const list = out.get(held.w) ?? [];
    // by the printed name: two kit ids that print one name are one item (the
    // gate reads names)
    const cur = list.find((p) => p.spellName === spellName);
    const secondStage = SECOND_STAGE_PRESSES.has(id);
    if (cur) {
      cur.count++;
      if (secondStage) cur.secondStage = true;
    } else
      list.push({
        spellId: id,
        spellName,
        count: 1,
        firstSeconds: h.tSeconds,
        ...(secondStage ? { secondStage } : {}),
      });
    out.set(held.w, list);
  }
  return out;
}

/** The clause's fixed head — also what the legend looks for. */
export const PRESSED_DURING_NOTE_HEAD = " | pressed during it: ";

/**
 * What an item says when a refused press of it was its button's second stage
 * (Alter Time's return, Stasis' release — `SECOND_STAGE_PRESSES`): the stage
 * ends an aura of the player's own, which `/cancelaura` does while controlled
 * (user ruling R45, 2026-11-15: "advise the player to make the macro"; one
 * fact-style note, the same words for every listed spell). Holds no `|`, `×`
 * or `,` — the clause's separators.
 */
export const SECOND_STAGE_MACRO_NOTE =
  " (second stage: a /cancelaura macro fires it under control)";

/** ` | pressed during it: Desperate Prayer ×12, Fade ×3`; "" for none. Always
 *  the last clause of its line. An item refused as its second stage carries
 *  `SECOND_STAGE_MACRO_NOTE` after its count. */
export function formatPressedDuringNote(
  presses: readonly IPressedDuringControl[] | undefined,
): string {
  return presses?.length
    ? `${PRESSED_DURING_NOTE_HEAD}${presses.map((p) => `${p.spellName} ×${p.count}${p.secondStage ? SECOND_STAGE_MACRO_NOTE : ""}`).join(", ")}`
    : "";
}

/** A control line without its `pressed during it:` clause (always the last
 *  one). For a reader that looks for the CONTROL's name in the line's text
 *  (`resLedgerPrune`): the clause names the owner's own cooldowns, and a
 *  priest's refused Psychic Scream is not a Psychic Scream on anyone. */
export function stripPressedDuringNote(line: string): string {
  const i = line.indexOf(PRESSED_DURING_NOTE_HEAD);
  return i < 0 ? line : line.slice(0, i);
}

/** The clause as the gate re-parses it (`checkPressedDuringControlNote`):
 *  group 1 = the `Name ×N, Name ×N` list, anchored at the end of the line. A
 *  name can hold a comma (Invoke Xuen, the White Tiger), so an item ends at
 *  its ` ×N`, not at a comma. */
const MACRO_NOTE_RE_SRC = SECOND_STAGE_MACRO_NOTE.replace(
  /[.*+?^${}()|[\]\\/]/g,
  "\\$&",
);
export const PRESSED_DURING_NOTE_RE_SRC = String.raw` \| pressed during it: ((?:[^|×]+ ×\d+(?:${MACRO_NOTE_RE_SRC})?)(?:, [^|×]+ ×\d+(?:${MACRO_NOTE_RE_SRC})?)*)$`;
/** One `Name ×N` item of that list: group 1 = the name, group 2 = the count,
 *  group 3 = `SECOND_STAGE_MACRO_NOTE` when the item carries it. */
export const PRESSED_DURING_ITEM_RE_SRC = String.raw`(.+?) ×(\d+)(${MACRO_NOTE_RE_SRC})?(?:, |$)`;
