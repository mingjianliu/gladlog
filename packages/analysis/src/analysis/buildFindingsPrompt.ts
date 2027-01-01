import { MENU_FACT_KEYS, MENU_FIELDS, MENU_KIND_BY_TYPE } from "../context/promptCarrierGrammar";
import {
  OTHER_REFUSAL_REASONS,
  VISION_OBSCURED_WHY_WORDS,
} from "../context/spellOutcomeLines";
import { CANDIDATE_TYPE_FLAGS } from "../data/candidateTypeFlags";
import { CANDIDATE_TYPE_REGISTRY } from "../data/candidateTypeRegistry";
import {
  LATE_WINDOW_SECONDS,
  PRE_WALL_SECONDS,
  REACTION_WINDOW_S,
  TIMING_DAMAGE_WINDOW_S,
  TIMING_SPIKE_THRESHOLD,
  UNNECESSARY_TARGET_HP_PCT,
} from "../utils/cooldowns";
import {
  DR_CHAIN_LOOKAHEAD_S,
  MISSED_CLEANSE_THRESHOLD_S,
  PURGE_PRESS_REMOVALS_TEXT,
} from "../utils/dispelAnalysis";
import {
  CD_WASTE_SHARED_COOLDOWN_NOTE,
  cdWasteSpellNames,
} from "./candidateFindings";
import { CD_HOARD_RESPONSE_S } from "./candidates/cooldownTiming";
import { EVENT_LEGEND } from "./coachingBatches";
import { decisionLines, decisionReview } from "./decisionNotes";
import { serializeFactsBlock } from "./factFormat";
import { FINDING_CATEGORIES } from "./findingCategories";
import {
  citableEventCount,
  EVENT_MENU_HEADER,
  findingsPromptHead,
  menuRowHead,
} from "./findingsCount";
import { KICK_OUTCOME_S } from "./kickPressure";
import { type CandidateEvent, isTimedCandidate } from "./types";

/** The category enum rendered into the prompt (the same constant the audit
 * normalizes against -- single-source predicate). */
const CATEGORY_UNION = FINDING_CATEGORIES.map((c) => `"${c}"`).join("|");

/** Cost-norm guard-note wording (#25, 2026-08-14 挂账清理 Task D): appended to
 * every legend line whose type can carry a `facts.costNorm` fact
 * (cd-waste), so the wording has one home. The fact itself (whether costNorm
 * is present, and its phrase) comes from curatedAbilityFacts.ts's `costNormPhrase` —
 * candidateFindings.ts's cost_norm sign-off book — this string only explains
 * what the field MEANS to the model, same split as ownerCanDispel above. */
/** X1: what a cd-waste row whose facts.spell ends
 * `CD_WASTE_SHARED_COOLDOWN_NOTE` says (`cdWasteSpellFact`) — the buttons of
 * one DB2 charge pool, none of them went off (a press the game refused —
 * SPELL_CAST_FAILED — is no use: acceptance 7e2a3c95 #4, fe1a9355's
 * Spellwarding "not yet recovered"). */
const CD_WASTE_SHARED_LEGEND_NOTE = ` When facts.spell lists several abilities joined by " / " and ends "${CD_WASTE_SHARED_COOLDOWN_NOTE}", they are the buttons of ONE cooldown — pressing any of them puts the others on cooldown too — and none went off: one unused cooldown, so never count or coach them as several.`;

const COST_NORM_LEGEND_NOTE = ` When facts.costNorm is present, the named ability (e.g. Divine Shield/Ice Block) is mechanically usable but its real-game cost is too high to recommend as a routine reaction — echo the costNorm caveat and suggest it only as a last-resort/emergency option, never as "you should press this to block/mitigate".`;

/** Intent guard (BACKLOG #26 Task 2 — "pressed but rejected ≠ never
 * pressed"), for a line whose facts.spell IS the pressed ability: cd-waste
 * (triage 2026-09-29 F-W1, ruling 2026-09-30 R7 = A). The fact is set by
 * `formatAttemptedFact`; auditFindings.ts downgrades the severity. */
const ATTEMPTED_LEGEND_NOTE = ` When facts.attempted is present, the player DID try to press this ability and the game rejected the cast (facts.attempted names the reason(s) in the report's words — "not ready yet" (a locked school, the spell's own cooldown or the global cooldown), "under crowd control", "silenced", "out of range" and the like) — never phrase this as "never pressed", hoarding or negligence; phrase it as the attempt being blocked and, if relevant, coach clearing that blocker (positioning/CC break) sooner.`;

/** The intent-guard note for cd-hoarded (BACKLOG #26 Task 2; triage 2026-09-29 F-H2, user
 * ruling 2026-09-30 R1 = B): a rejected press excuses "held" only while the
 * player could not act afterwards. facts.freeAfterAttemptS is measured by the
 * owner gate's own intervals (`actWindowFor`); the threshold is the gate's
 * REACTION_WINDOW_S. 95127ab4: six rejects in a stun before t, then 5.2 s free
 * with the cooldown in hand — the old note forbade "held" outright. */
const ATTEMPTED_HOARD_LEGEND_NOTE = `facts.attempted records a rejected defensive or heal and its reason. facts.attemptedAt gives offsets from facts.t. facts.freeAfterAttemptS estimates time outside known blocks after the last rejection. If absent or under ${REACTION_WINDOW_S} s, never phrase this as hoarding, negligence or a missed retry. Otherwise mention both the rejection and the remaining time without assuming a retry could succeed.`;

/** A round can have several crises. Include each applicable note once,
 * even when only the second crisis has a rejected press or a team save. */
function crisisNotes(candidates: CandidateEvent[]): string {
  const fields = new Set(
    candidates
      .filter((c) => c.type === "cd-hoarded")
      .flatMap((c) => Object.keys(c.facts)),
  );
  const notes: string[] = [];
  if (fields.has("ownerCc"))
    notes.push(
      "facts.ownerCc lists control, flight and school locks. facts.ownerFreeS estimates the total time after facts.t when at least one listed option was outside known blocks — a total, not one window: when it came in separate pieces facts.ownerFreeLongestS is the longest unbroken one. A school lock affects its school only and some abilities work in a stun. Discuss only that free time.",
    );
  if (fields.has("spentElsewhere"))
    notes.push(
      "facts.spentElsewhere lists saves used on someone else. Say where they went without judging that choice or calling them held." +
        // user ruling 2026-12-27 (question 9, C): that one save is judged as an allocation
        (candidates.some((c) => c.decisionEvidence?.some((e) => e.kind === "saveAllocation"))
          ? " A row with a save-allocation note is the exception for the save that note is about: follow the note's own instruction."
          : ""),
    );
  if (fields.has("crisisUnitSaved") || fields.has("teamAnswered"))
    notes.push(
      'Mention any facts.crisisUnitSaved (target self-save) or facts.teamAnswered (teammate support). Neither was the player’s own response. "Alter Time (return)" means the snapback. "broken" marks when protection broke.',
    );
  if (fields.has("pressedLate"))
    notes.push(
      `facts.pressedLate lists uses in the next ${CD_HOARD_RESPONSE_S} s after the window. Describe the delay, never say unused.`,
    );
  if (fields.has("ownBurstPressed"))
    notes.push(
      "facts.ownBurstPressed lists offensive cooldowns in the preceding 2 s, with time before the HP reading. Consider the damage trade-off.",
    );
  if (fields.has("otherAttempts"))
    notes.push(
      "facts.otherAttempts lists rejected presses of other defensives on cooldown (×N counts presses). The player tried to respond. Do not infer whether they tried the listed options from this field.",
    );
  if (fields.has("attempted")) notes.push(ATTEMPTED_HOARD_LEGEND_NOTE);
  return notes.length ? " " + notes.join(" ") : "";
}

/** T183 (ruling R73): slow-defensive-response's clause for
 * `facts.pressuredReadToT`, inside the parenthesis about pressuredHpT.
 * Printed only in a menu where a row carries the field (`legendLines`) —
 * 2 rows of the 605 do, and the clause sat in every menu with the type. */
export const PRESSURED_READ_TO_LEGEND_NOTE =
  "; when facts.pressuredReadToT is present the window's damage had paused while one of its cooldowns was still running, and the low was read on past facts.windowEndT to facts.pressuredReadToT — at most 10 s, never into the next window — so facts.pressuredHpT can be after facts.windowEndT";

/** slow-defensive-response's intent-guard note (triage
 * 2026-09-29 F-S1). The line's own spell is the ENEMY's opener (facts.leadCd),
 * so "this ability" would hand the owner the enemy's cooldown (codex review);
 * the rejected presses are the owner's ally-reaching save cooldowns. */
const ATTEMPTED_RESPONSE_LEGEND_NOTE = ` When facts.attempted is present, the player DID try to press one of their own ally-reaching defensive cooldowns inside that window and the game rejected the cast (facts.attempted names the reason(s) in the report's words — "not ready yet" (a locked school, the spell's own cooldown or the global cooldown), "under crowd control", "silenced", "out of range" and the like) — never phrase this as the player not answering; phrase it as the answer being blocked and, if relevant, coach clearing that blocker (positioning/CC break) sooner.`;

const DPS_LEGENDS: Record<string, string> = {
  "burst-into-mitigation": `- "burst-into-mitigation": facts.target had facts.mitSpell (facts.mitPct% damage reduction) running for most of your offensive cooldowns (facts.spell), and facts.betterTarget was a softer target available in that window. When facts.mitDefers is present instead of facts.mitPct, the wall was Time Dilation: it reduced nothing — facts.mitDefers ("defers Nk") is how much of the damage it held back during your burst (half of each hit), which lands on the target later as its own ticks. State only that the mitigation was up and the alternative existed — do NOT assert the burst therefore failed or that swapping would certainly have gotten a kill. Coach target selection at the moment of opening. The wall was already up when you opened (a wall the target pressed after you opened is never listed here). When facts.duringExternal is present the wall was an ally-applied external and it states what YOU kept doing while it was up (damage on that target, share of your enemy-player damage, and seconds with attack activity on that target, including damaging attacks refused by immunity) — quote it as measured; it is not by itself a verdict.`,
};

export function ccLegend(reaction = "so there was a cast bar to react to.") {
  return `- "cc-avoidable": the player was hit by hard CC facts.spell at full DR (not yet diminished) and spent facts.durationS seconds under it (it may have been broken early — never call it "the full duration"), and the enemy was VISIBLY CASTING it beforehand (facts.castBarSeen) with the player free to act (off the global cooldown, not controlled) at some instant from one second into that bar until it landed — ${reaction} Before it landed, facts.avoidableWith was available — can be used to avoid this kind of control. Coach reacting with one of these tools next time, or note that holding it for a bigger threat may have been the right call — never assert that using it would certainly have prevented what followed.`;
}
/** Conditional legends common to every owner perspective (emitted only when
 * the menu contains that type; without it the prompt bytes are unchanged). */
/** @internal exported for test/fact9Batch2.test.ts (the kick-eaten legend's immunity lists vs FULL_IMMUNITY_IDS) */
export const CHAIN_LEGENDS: Record<string, string> = {
  "missed-cleanse": `- "missed-cleanse": a high-value enemy debuff (a CC, root or curse — facts.cc names it) sat on ally facts.target for facts.duration seconds. A removal was possible during this window. Without facts.latencyS there was no friendly dispel. With facts.latencyS a friendly dispel removed it (that line is about a LATE dispel: the debuff WAS dispelled, so never write that nobody dispelled it or that it ran its course). facts.latencyS measures seconds from the start of the first continuous ${MISSED_CLEANSE_THRESHOLD_S}-second interval when the same removal was ready, its caster was free to cast it and the target was within reach, until the actual dispel. This clock belongs to the owner when facts.ownerDispelSpell is present, otherwise to the teammate or teammates listed in facts.eligibleDispellers. The actual dispeller may be someone else. facts.target ALONE (not the team) lost facts.postCcDamageK k health to hits in the 5 s after it landed; facts.postCcAbsorbedK, when present, is what its shields ate on top of that in the same 5 s. facts.worth is the signed dispel tier for this debuff on this role (must / worth / situational = must dispel / worth dispelling / depends on timing; must drops to worth when nothing came of it; self-impossible = a hard-CC'd healer target only a teammate could cleanse); facts.verdict=unsigned means the debuff has no signed tier yet and facts.priority is the legacy one. facts.dispelType = the debuff's dispel type (Magic, Curse, Poison, Disease). facts.drChainRisk=yes = the debuff landed with no diminishing returns on its category yet AND an enemy applied another control of the same category to facts.target within ${DR_CHAIN_LOOKAHEAD_S} s after this one ended — what followed in this round, not a prediction; "no" = one of the two did not hold. Coach dispel priority/awareness. facts.eligibleDispellers lists teammates who had a removal ready, were free to cast it and could reach the target for ${MISSED_CLEANSE_THRESHOLD_S} continuous seconds. For late dispels it lists only teammates tied for the earliest such start. Mass Dispel is never counted as a removal here, ready or not: never fault anyone for not spending it on this debuff. facts.ownerCanDispel="no" means the owner did not have a removal for this debuff type ready, free to cast and within reach for a continuous ${MISSED_CLEANSE_THRESHOLD_S} seconds during this window. This field is omitted when the owner dispelled the debuff, had such an interval later than the listed teammates, or when missing positions leave the owner’s reach unknown. Its absence alone never means the owner dispelled it or was the one who was late. When facts.ownerDispelSpell is absent, do not blame the owner for the delay. Only when facts.ownerCanDispel="no", phrase the finding as a call-out/communication suggestion ("call for a dispel"/"ask X to cleanse it"), NEVER as "you should have dispelled it" or "use your cleanse/purify". facts.ownerSelfRemoval (when present): the debuff was on the owner, and the owner had that button ready when it landed, which clears such debuffs from its own caster (it is not a dispel and cannot help anyone else; Divine Shield / Ice Block are also the owner's big defensive) — facts.ownerSelfRemovalFreeS = seconds of the window the owner could press it; state it as an option the owner had, never as a must. facts.rootReachProvenS=N/M (roots only): of the root's M seconds, the rooted player could reach their targets on N; any other second they were hard-CC'd (cleansing the root would not have freed them). N = M: treat it as a minor item. Absent = unknown or it mattered, not harmless. facts.dispellerCastingS (when teammates are listed): every teammate listed in facts.eligibleDispellers was hard-casting, holding an empowered cast, channelling or drinking for at least that many seconds of the window (facts.dispellerCastingSpells = what the least-busy one was doing; facts.dispellerCastingPreCommitted=yes = it started before the debuff landed; facts.dispellerPressed = what that same teammate pressed inside the window, in order, seconds after facts.t — state the presses, never a reason for them the log does not give). facts.ownerCastingS (when present): the owner was hard-casting, holding an empowered cast, channelling or drinking for that many seconds of the window (facts.ownerCastingSpells = what; facts.ownerCastingPreCommitted=yes = one of those started before the debuff landed, "no" = all of them started after it); absent = no such span was logged, which is also what instant casts look like — not proof of free hands. facts.ownerDispelSpell names the button the owner had for it. facts.dispellersCcS (when present): for that many seconds of the window every player who could remove it (the owner included, when the owner can) was hard-CC'd, silenced, locked out or in their own flight at once — time nobody could cleanse it. facts.attempted: the owner pressed that dispel during the window and was rejected (the reasons, in the report's words) — coach what locked them out, not a missing press. facts.reservedDispelAttempted (when present): the owner pressed the dispel it names (Mass Dispel) and was rejected; it is not facts.ownerDispelSpell, so never write that they tried that one, and never fault them for it. facts.ownerDispelUsed (when present): the dispel it names DID go out inside the window — "Spell×N on X +a/+b s" = N times on X, a and b seconds after facts.t — so it was not locked out for the whole window: say where it went. facts.coRemovesBacklash: a backlash debuff that was on facts.target at some point in the window and that the dispel would also have removed if pressed while it was up — every dispel button able to remove this debuff removes its type too (the dispeller eats its penalty, e.g. Unstable Affliction's silence); in the corpus, such dispels that also remove a CC were not a net loss — state it, never treat it as an excuse.`,
  "missed-purge": `- "missed-purge": enemy facts.enemy kept a high-value buff (facts.buff, facts.priority) running facts.duration seconds without being purged while a purge was available (facts.inKillWindow says it overlapped your team's kill window). facts.purgeableOnTarget = how many purgeable (Magic) buffs that enemy carried when this one went up, this one included: one press removes a fixed number of them (${PURGE_PRESS_REMOVALS_TEXT}) and the player does not pick which, so with N on the target a press that removes r takes this buff about r times in N — weigh the miss by it. Coach offensive dispel usage.`,
  // GH #25 MD 特例 (2026-08-21, user-ruled): Mass Dispel is a STRATEGIC
  // ability (the only removal for Ice Block/Divine Shield) — holding it is
  // often correct, so this legend must stay a "window worth considering",
  // never an accusation. The emitting gates already required the strategic
  // reserve to be demonstrably moot (facts.strategicImmunities).
  "md-cyclone-window": `- "md-cyclone-window": an enemy cyclone CHAIN (facts.cycloneHits landings on facts.targets, facts.windowFromT–facts.windowToT s) locked your teammates under real pressure (facts.pressure) while your Mass Dispel sat ready and its strategic targets were moot (facts.strategicImmunities). This is a LOW-severity "window worth considering", NOT a mistake claim: holding Mass Dispel is often correct, and the facts only establish this particular window had no strategic reason left to hold. Phrase as "this was a candidate moment for Mass Dispel on the cyclone chain" — never "you should have"/"this cost you".`,
  "kick-eaten": `- "kick-eaten": your hardcast (facts.interrupted) was interrupted by facts.source's facts.kick, locking the school for facts.lockout seconds — every spell of that school (facts.lockedSchool when present; a multi-school lock such as "Chaos (Fire + …)" locks every school it lists), instants included; only a spell of another school or a school-less action (a form, the PvP trinket) is free, and a spell that belongs to several schools stays castable while one of its schools is not locked. Some same-school spells the lock does not hold — among them one that no school lockout stops (the game marks it neither silenceable nor pacifiable — Barkskin, Dispersion, Stormstrike are such), one a buff put on the button only after the kicked cast had begun (Comet Storm under a Ray of Frost, Benediction under a Flash Heal), and a few others seen going out through a lock (Holy Fire, Demonic Circle: Teleport); the list is not complete — so do not write that every button of the school was unavailable when facts.postKick shows a same-school spell going out inside the lockout. When facts.kickSilence is present, facts.kick is an interrupt that also silences: beside the school lockout it left its own silence on the player for that long as logged (its [SILENCE] line; shorter than the lockout when it was dispelled or broken), and while a silence is on, a spell of another school is NOT free either — only what a silence does not stop is; the school lockout is a separate effect of the same spell, not an aura, and removing the silence does not remove it (when known, at cast start: the kicker facts.source stood facts.sourceDistYd yd away — a distance written "~N (position samples Ns apart)", here or in facts.nearestKickerDistYd, was read across two position samples that far apart in time: a straight-line estimate, to be quoted as "about N yd" and never as a measurement; "kicker" in the next three facts means an enemy whose kick was ready then and who was not crowd-controlled — the nearest one was facts.nearestKicker at facts.nearestKickerDistYd yd (not necessarily the source), facts.kickersInRange of them stood inside their own kick range, and facts.maxKickRangeYd is the longest kick among those — all three are read at the instant the cast began and nowhere else: the count compares each kicker's distance, from position samples, with the listed range of its kick, takes "ready" from the cooldown ledger's reading of that kick, and line of sight is not read; they do not say who could kick later in the cast bar, so quote it as "N in kick range when the cast began", never as "N enemies could interrupt you"; facts.sourceKickReadyAtCastStart=no (ready Ns later) means this kicker's kick was still on cooldown when the cast began and came back N s into it, so the cast was started inside a kick-free moment that ran out; facts.kickDepthPct (when present) is how far into the cast bar the kick landed, as a percentage of the player's own median completed cast of that spell this round — an estimate, since one bar's haste can differ; depth <30% indicates a very early kick / juke opportunity; the fact is absent when the round has no completed cast of that spell to measure against or the bar had already run longer than that median, and then say nothing about how deep the kick landed; facts.kickImmunityEnded="<buff> Ns into the cast" means the cast was started while that buff made the player immune to interrupts and the buff ran out N s into it, before the kick — a timing fact about when the cast was started, not evidence of a missed fake). When facts.phase=channel the kick hit the CHANNEL facts.channelS seconds after the spell had already gone out — it landed (a CC was applied, a channel was ticking); never write that it did not land or was stopped before it went out, and do not suggest fake-casting it; the lockout facts still apply. Never assume the interrupted spell targeted the kicker. facts.channelPressTarget records only whom a successful channel press targeted ("kicker" or "other unit"), never a later tick. Otherwise treat the target as unknown. Spell reach is relative to its target, interrupt reach to the caster. Never use their comparison to rule out movement. Coach casting from outside the kicker's interrupt range ONLY when facts.outRangeable starts with "yes"; "withhold (…)" gives a reason to skip range advice — the spell (facts.yourReachYd; its cast range without an area's radius is what counts) does not reach farther than the kick (facts.kickRangeYd), the kick landed during the channel, the kicker was already inside kick range (or within hitbox reach of it, or within the distance this kick landed from), stood close enough beyond it to walk in before the cast finished, had just used a gap-closer (a charge, leap or teleport onto you), still had one ready, or used one or got it back during the cast, another ready kicker stood in range with a longer kick, the player was rooted or controlled (facts.youImmobileAtCastStart; facts.youImmobileEndedS, when present, = it ended that many seconds into the cast, before the kick — free to move for the rest of the bar), or the log cannot tell (the kicker's distance is unknown or only approximate, or a gap-closer's cooldown is unknown). facts.kickRangeYd is the kick's official cast range, which the game measures between hitboxes, while every distance in these facts is between the two players' centres — so a kick lands from more centre-yards than that number, a melee kick between two moving players most of all. facts.kickLandedFromYd (when present) is the centre distance this very kick landed from, beyond its official range: the kicker was in reach from there, so never write that the kick came from out of range, and never name a distance to keep from the official number alone. Unless explicitly permitted, do not coach out-ranging this kick. In both title and explanation, omit any verdict about whether moving would have worked. Never infer that the player could not have stood farther away. State the recorded distance only if useful, then give a timing cue (e.g. wait for the interrupt to be spent or the kicker to be controlled). Suggest fake-casting only for a cast that had not already gone out. Keep any "yes" suggestion conditional. "yes" covers only gap-closers the kicker was seen using this round. facts.postKick says what the player did in the 5 s after the kick — the idle / first cast / switch reading covers those 5 s, while its "inside the lockout" list runs to the lock's end, past those 5 s when the lock is longer ("… before dying Ns after the kick" = the player died N s after the kick and the window ends there — say that span, never 5 s, and never treat the time after the death as idle): "pressed Nx but rejected (…)" means the log has N refusal rows for spells the lock covers, the game answering "not ready" each time — N counts those rows, the attempts the client sent, not key presses: the log does not say how many presses produced them (a held key or a macro repeats an attempt), so say the player kept trying or that N attempts were refused, never that they pressed N times; "not ready" is the answer the game gives for a locked school, and also for a spell on its own cooldown or inside the global cooldown; the log does not tell these apart, so say those attempts were refused while the school was locked, never that each of them was ready and only the lock stopped it — "inside the lockout" lists only the presses made while the school was still locked (the lock ends after facts.lockout seconds, or earlier once a spell of the locked school that the lock holds went out or began its cast bar), so later rejects are not in it and it is not a count for the whole 5 s; a "no successful cast" line covers the whole window, so its "after the lockout pressed Nx but rejected (…)" lists the "not ready" presses made once the school was free again — the spell's own cooldown, the global cooldown or something else, never the lock — and its "refused for another reason" clauses run to the window's end too (the offsets past facts.lockout say which presses came after the lock); "refused for another reason Nx — <reason> (…)" lists presses the log gives a reason of its own for — out of range, can't cast while moving, target not in line of sight, ${VISION_OBSCURED_WHY_WORDS.join(", ")}, under crowd control, silenced, its cast bar began and was stopped, ${Object.keys(OTHER_REFUSAL_REASONS).join(", ")}, or "client reason not translated" when the client's text is none of these: the lockout is not what the log gives for them, so never count them as rejected by the lockout — state the reason given (on an "acted on another school" or "first successful cast" line these too are only the presses made while the school was still locked); inside the brackets each spell carries when each of its rows was logged, in seconds after the kick ("Riptide×3 +0.2/+0.9/+1.4s" = three refusal rows, in that order — never reorder or merge them, and never call them three key presses); in "acted on another school Ns later (Spell; …)" the qualifier says how that cast was made: "hard cast", "empowered cast" (held and released), "channel" (a channeled spell) or "not a hard cast"; "; first cast Ns later (Spell)" after it = an earlier cast went out first (it can be of the locked school: once the lock was over, or inside it when it is a spell the lock does not hold — then it shows nothing about the lock's length or about the school's other spells); "outside the locked school Nx not ready yet — its own cooldown or the GCD (…)" means they tried a spell the kick did not lock and the game said it was not ready (its own cooldown, or the global cooldown after a cast) — an attempt to act, not idle time — never describe that as doing nothing, freezing up or waiting out the lockout; "a spell the lock does not stop Nx not ready yet — its own cooldown or the GCD (…)" is the same for a spell of the locked school that the game's own data says a school lockout does not stop: the lock did not refuse those presses; "inside a later kick's lockout Nx not ready yet (…)" lists presses of a spell outside this lock whose school a later enemy kick on the player had locked by then — refused while that other school was locked; "still inside an earlier kick's lockout Nx not ready yet (…)" is the same for a school an enemy kick BEFORE this one had locked and still held; "kicked again Nx (<spell> +Ns by <kick>)" = the player began that cast bar and another enemy kick ended it N s after this one — the player acted and was interrupted again, so never call it a refused press or idle time; "its own cooldown Nx — still not ready after the lock (…)" lists presses made inside the lock of a spell the global cooldown does not touch that the game still refused after the lock was over, with no cast of it in between — that spell was on its own cooldown, so never say the lock stopped those presses. facts.ccInWindowS (when present) is how many of those 5 s the player was CC'd, silenced, kicked again or in their own Deep Breath / Breath of Eons / Dream Flight flight — time they could not act at all, never a choice to wait; a PvP trinket or break racial pressed there is a CC break, not "acting on another school". Pressure and outcomes around the kick, on both sides: facts.ourLowUnit fell to facts.ourLowPct% at second facts.ourLowT (the lowest HP the log shows for that side inside the lockout, at the second it happened — it can sit below the [STATE] number of that second; a unit inside a full immunity — Ice Block, Divine Shield — is not read as low for those seconds; one under Blessing of Protection, Blessing of Spellwarding or Cloak of Shadows, which stop one kind of damage only, or Aspect of the Turtle, which deflects attacks while damage over time still lands, still is), facts.ourDeathUnit died at facts.ourDeathT (the death was observed from the kick through ${KICK_OUTCOME_S} s after the lockout ended, so it can be after the locked school was free again); facts.enemyBurst names the enemy's offensive cooldowns that were already running when the kick landed (one pressed after the kick is not listed); facts.theirLowUnit / facts.theirLowPct / facts.theirLowT and facts.theirDeathUnit / facts.theirDeathT are the same HP and death readings for the enemy side, and facts.ourBurst names the offensive cooldowns of the player's team that were already running when the kick landed. facts.castStartT is when the kicked cast began (seconds, like facts.t); facts.burstAfterCastStart (when present) names which of those burst cooldowns went out only after the cast had begun, with how many seconds into the cast. A burst fact says only that the cooldown's effect was running then — not that it did damage, and not that the other side was low or losing HP: a side was low or lost a player only where its Low / Death facts say so, and with a burst fact alone say that the cooldown was running when the kick landed and nothing more — it can have ended inside the lock, so never write that it ran for the whole lockout. Use the time span each fact states; never write that the kick helped either side's attack or defence. facts.burstReady (only when the line has none of the Low / Death / Burst facts above) names offensive cooldowns of the player's team that were ready when the kick landed — say only that they were ready; readiness alone does not show that the team delayed its go, so never write that the kick slowed, delayed or cost the team's tempo or opener. A kick with none of these facts is not listed. Describe what was going on using only these facts; never claim the kick decided a death or the round. The player's own cast control this round (present only when the log was recorded by this player): facts.yourCancels hardcasts they stopped themselves, roughly facts.yourCancelMedianPct% of the way in (median, an estimate); facts.baitedKicks enemy kicks went out while one of those casts was stopping and hit nothing — consistent with a working fake; facts.baitedThisKickerT are the seconds logged for THIS kicker's kicks that went out that way — while one of those casts was stopping, interrupting nothing (for a pet's kick, the second of its owner's command where the log pairs one with it, and otherwise the pet's own); it says where that kick went, not that the kicker was fooled, and is no stronger than facts.baitedKicks; facts.stoppedJustBefore="<spell> Ns before (~Ms in)" (when present) means the player stopped a cast of <spell> themselves N s before starting the cast that was kicked, M s into that bar — state it as what happened, without calling it a fake or a failed fake. A stopped cast alone is not a fake cast (moving stops a cast bar too) — call it a fake only through facts.baitedKicks. When facts.baitedKicks is above zero, a kick went out into one of the player's stopped casts at some point this round — before or after this kick; when facts.yourCancels is zero, no stopped cast was detected (not proof that none happened). These are round-wide counts, the same on every kick-eaten row of the round: facts.cancelsBeforeThisKick and facts.baitedBeforeThisKick (present beside a non-zero count) are how many of them had happened before this kick landed, and only those may be described as earlier, already or by then — a second in facts.baitedThisKickerT greater than facts.t came after this kick. The round-wide counts are not about this kick unless facts.baitedThisKickerT names it, never turn facts.yourCancelMedianPct into a recommended fake depth, and never claim the kicker read, waited out or adapted to the player's fakes. facts.sameKicker (when present) = "<kicker> ×N (<spell> ×n + …)": how many of the round's interrupts on the player came from this line's kicker, and on which spells — counted over EVERY kick on the player, including ones this menu does not list. State the pattern when it is one (the same player keeps kicking the same spell); it is a count, not evidence about why any single kick landed.`,
  "death-setup": `- "death-setup": a precursor moment tied to a later friendly death at facts.deathT (facts.victim = who died; facts.kind: "healer-locked" = one CC (facts.cc) held the healer (facts.healer) for at least 3 s of the 12 s before the death; facts.t + facts.duration = when that CC ended, often before the death — or when the round ended, if that came first (a Solo Shuffle round ends at its first death; a CC still up then is cut there, not at its full length). facts.chain = the CCs of the healer's whole cannot-cast run(s) touching those 12 s, from facts.chainFrom, each written "name start-end" in seconds (time no entry but a root covers — a gap between one entry's end and the next one's start — nothing in the chain stopped the healer casting in: two entries are back to back only when the next starts where the last ended; a "(root)" entry stopped the healer moving but not casting; a "(school lockout)" entry is a kick that locked one school of spells, counted as time the healer could not cast; an "(own flight)" entry is the healer's own Deep Breath / Breath of Eons / Dream Flight — time they could not cast that no enemy caused); facts.lockedS = seconds of those 12 s the healer could not cast — a total, not one unbroken stretch: when it came in separate runs facts.lastRunS is the length of the last unbroken one, and facts.gaps lists each stretch between two runs as "start-end: the healer's own casts logged in it", each with its second — an instant or a finished cast time; a channel or an empowered spell is logged where it starts, whether or not it ran to its end ("no cast logged" = none; the gap was still time nothing in the chain stopped a cast; "+N more" = further casts not listed); facts.freeBeforeDeathS = seconds from the end of the healer's last cannot-cast span to the death (0 = none at the printed precision: still locked at the death, or out for under 0.05 s) — like the gaps above it is clock time outside those spans, not time shown castable: the healer's own casts, global cooldown, reach and sight in it are not read; facts.landedWhileLocked=true = the named CC landed on a healer who already could not cast; facts.readyDuringControl = the healer's own cooldown buttons (evaluated for use on the healer themselves, whether or not actually pressed) that at some instant inside facts.cc, before the healer's own death, were off cooldown, affordable and not stopped by that CC or anything else on the healer — a reading of what was in hand, not a finding that any of them should have been pressed). For a chain finding, anchor on the death-setup event id(s) ALONE — their facts already carry both {{t}} (the setup moment) and {{deathT}} (the death); do NOT also reference the death event id, whose own t differs and would make {{t}} ambiguous. Describe the sequence neutrally — "at {{t}}s X happened; at {{deathT}}s the death followed" — and suggest what to do differently at the setup moment. The no-causation hard rule still applies: never write that the setup "led to"/"caused"/"resulted in" the death.`,
  "external-unused": `- "external-unused": teammate facts.victim died at facts.t while the cooldown ledger read external defensive facts.external of the player (facts.owner) as off cooldown at death. facts.freeGapS is the longest earlier gap in the final window after known restrictions, not necessarily the time just before death. It is not a continuous window to press: this event's Decision evidence line gives the gap's bounds, the player's successful casts inside it (a channel's or an empowered cast's row is its start), what the ledger's reading rests on, and any press of the external refused after the death. It does not prove the player could cast at death. Coach external usage priorities; never claim the external would certainly have saved them.`,
  // FT-T15 M1 (2026-10-10): the type had no legend at all (33 rows / 33
  // prompts on the 605 capture) — the model saw the word "questionable" and
  // two undefined numbers. The legend states the readings
  // `annotateDefensiveTimings` requires for its "Unnecessary" tier, from the
  // same constants, and what the two facts are (`candidates/death.ts`'s
  // `questionableExternalEvents`). targetHp is the press reading (A21
  // extension).
  "questionable-external": `- "questionable-external": at facts.t facts.caster pressed the external facts.spell on facts.target, who was at facts.targetHp% HP at the press (the HP just before the press, not the [STATE] reading of that second). The line is listed only when these readings all held: that HP was ${UNNECESSARY_TARGET_HP_PCT}% or higher; facts.target took less than ${TIMING_SPIKE_THRESHOLD / 1000}k damage in the ${TIMING_DAMAGE_WINDOW_S} s before the press and less than that again in the ${TIMING_DAMAGE_WINDOW_S} s after it (the caster's own damage when the log does not resolve the target); and the press was not inside an enemy burst window or an enemy offensive cooldown's run, nor within ${PRE_WALL_SECONDS} s before or ${LATE_WINDOW_SECONDS} s after one. facts.nearestBurstGapS = seconds between the press and the nearest enemy burst window (two or more enemy offensive cooldowns pressed together, or one heavy one), before or after it; "n/a" = the round had no such window. These are readings at the press, not a verdict on it: the type name says only that they held, and the log does not record what the caster was answering.`,
  // Signal-expansion batch 1 (2026-08-06, BACKLOG #18 second batch, design:
  // docs/superpowers/specs/2026-08-07-signal-expansion-batch1-design.md).
  "healing-gap": `- "healing-gap": the healer produced no heals or casts for facts.durationS seconds starting at facts.t (the gap runs facts.t → facts.t+facts.durationS; facts.freeS of that was free of CC — time they COULD have cast), while facts.pressured (facts.pressuredSpec) took real damage and a teammate sat at facts.lowestAllyHp% HP during the gap — that crisis HP is why this gap was reported, not the gap length by itself. Coach healing rotation/triage awareness during that stretch. When facts.attempted is present, the healer DID press inside the gap and the game rejected the cast(s) (facts.attempted names the reason(s) in the report's words) — never phrase the gap as idle; phrase it as the casts being blocked and, if relevant, coach clearing that blocker (line of sight, range) sooner.`,
  "position-mistake": `- "position-mistake": the log owner's own movement (facts.kind). "stayed-in" = through an enemy burst the owner gained little distance on facts.enemy, who started in close range, and took an HP drop (facts.hpStart% → facts.hpMin%, the lowest HP the log shows for the owner inside the span — it can sit below the [STATE] numbers of those seconds; facts.enemy = the ONE enemy the span's distances are measured to — the enemy player who dealt the most damage to the owner over the span (facts.topDamager names the same player) — facts.dist yd away at the span start and facts.endDist yd at its end; when no enemy damage landed in the span (no facts.topDamager), two enemies tied for the most, or that enemy had no position at either end, the span reads the nearest enemy at each end instead: facts.enemy is then the enemy nearest at the span start — not necessarily the one who dealt the damage — facts.endDist is the nearest enemy's distance at the span end, and facts.endEnemy names that enemy when it is another one; facts.topDamager (when present) = the enemy player who dealt the most damage to the owner over the span, pets included — name that player as the one hitting the owner, not facts.enemy, whenever the two differ; facts.minDist–facts.maxDist = the range of the nearest enemy's distance over the span's whole seconds — the nearest of ANY enemy at each second, so it can sit below facts.dist when another enemy stood closer than facts.enemy; facts.moved = the owner's straight-line displacement from span start to end — a walk out and back reads small, and an enemy keeping pace is not the owner standing still; facts.movedIncludes (when present) = what moved the owner inside the span without the owner doing it (an enemy Death Grip, a landed enemy knockback or pull, each with its time) — facts.moved then includes that displacement and is not all the owner's own movement; facts.ccS / facts.rootS = seconds of the span the owner was hard-CC'd / rooted and could not choose where to stand; a root inside a stun counts in both, so never add the two; facts.snaredS (when present) = estimated time under enemy movement slows during this span, rounded to the nearest second (DB2 snared auras only). Gaps in aura records can make this estimate high or low. Never present it as a minimum. A slow still permits movement, so it alone does not remove the choice of where to stand; facts.refusedPresses (when present) = presses the game refused inside the span, of spells that did not go out at all in it, with when (seconds after facts.t) and the reason given ("not ready yet" is also the global cooldown's answer) — the owner tried to act: say what was refused, never that they did nothing); "missed-push" = drifted facts.dist yards from facts.enemy when pressure was needed; "cd-out-of-range" = fired facts.spell while every enemy stayed beyond that spell's own reach for the next 5 s (summons and self-buffs are never listed). Coach the movement decision, not just cooldown usage.`,
  // No-causation guard (design doc, explicit): "sat available unused" is a
  // FACT about uptime; "and that's why you lost" is the banned inference —
  // do not let this legend, or a finding built from it, cross that line.
  // DEFENSIVE-001 (2026-08-07, BACKLOG #18 second batch, design:
  // docs/superpowers/specs/2026-08-07-defensive-001-design.md).
  // No-causation guard: "X was available before it landed" is a FACT about
  // the owner's kit at that instant; "using it would have saved you" is the
  // banned inference the wording below is written to avoid — the tool may
  // well have been better saved for later.
  "cc-avoidable": ccLegend(),
  // DEFENSIVE-003, rewritten 2026-09-01 (GH #60 phase 2, user-approved
  // sentence shape). Same no-causation guard as before — "nobody answered
  // inside 8 s while a tool was ready" is a FACT, "answering would have saved
  // them" is the banned inference — plus the crisis-no-response discipline for
  // the corpus reference: it is a descriptive contrast between two
  // populations, never a prescription, and the numbers must be cited, not
  // invented.
  "slow-defensive-response": `- "slow-defensive-response": at facts.t the enemy facts.caster (facts.casterSpec) opened facts.leadCd (+facts.extras; an extra marked "Ns later" was pressed N s after the opener, not with it, and one marked "by <enemy>" was pressed by that enemy, not by facts.caster): no counted answer from a friendly is logged within 8 s although a tool was ready (a counted answer = a wall / an external / a healing CD / a kite / facts.pressured's own reflect pressed in that window that turned a spell back / a control on an enemy who pressed a cooldown in that window and dealt damage to facts.pressured inside it or had a hit on them stopped by an immunity, that enemy's pets counting as that enemy (a root only on a melee-spec enemy; a disarm only on an enemy whose damage needs the weapon — a melee spec other than an Unholy Death Knight, or a Beast Mastery / Marksmanship Hunter) — a control on any other enemy, an enemy healer who only pressed a cooldown, is not an answer, and neither is one whose target neither damaged facts.pressured nor had a hit on them stopped by an immunity in the window, even if the control is why; a press that went elsewhere is not an answer either: an external aimed at another teammate, a healing CD that healed others and not facts.pressured, a control that did not land; another teammate's own self-protection wall or self-only healing CD, or an interrupt that interrupted nothing, is not an answer either; what else the log shows on facts.pressured in that window — a shield carried in from before it, a reflect, a press of another kind, ordinary healing — is not a counted answer and, when there is any, is listed on this event's Decision evidence line: with any listed, "no counted answer" is the claim, never "nothing was done"); facts.pressured fell to facts.pressuredHpPct% inside the burst's window — facts.t to facts.windowEndT, the burst's own span, never shorter than the 8 s answer window and often longer (at second facts.pressuredHpT — the lowest HP the log shows for them there; it can sit below that second's [STATE] number${PRESSURED_READ_TO_LEGEND_NOTE}). facts.diedInWindow=yes = a friendly died inside that same window (facts.t to facts.windowEndT), "no" = none did — the same outcome the reference below counts; state it as what happened, and the hard rule stands: never pin that death on the missing answer. Corpus reference (n=facts.refN burst windows of cell facts.cellKey, written bracket|opener spell id; facts.fellBack=no = windows opened by facts.leadCd in this bracket; yes = too few of those were on record, so the cell is every opener in the bracket ("bracket|*") or every bracket ("*|*") and the numbers are not about facts.leadCd alone): a friendly died inside the window facts.refDeathResp% of the time when answered within 8 s vs facts.refDeathNoResp% when not — descriptive contrast, not causal proof; cite the numbers, do not invent others. facts.refTop = the most common kinds of answer in that cell's answered windows (up to three), each with the share of those windows that used it — one window can use several; a reflect that counted as an answer is filed under "wall". facts.leadCdId is the opener's spell id, the key the cell was looked up by: never cite it or facts.cellKey as a number.${ATTEMPTED_RESPONSE_LEGEND_NOTE}`,
  // crisis-no-response (spec 2026-08-29 §1b, GH #58, Task 10, further
  // amended same-day — "不管分数线", the rating line is out entirely): the
  // reference is OUTCOME-based (death-within-10s for responders vs
  // non-responders in this bracket/damage cell), not rank-based, and `top`
  // (the most common answers) is computed over every responder, no
  // percentile filter. It is a descriptive contrast, not causal proof
  // (responders may have been in easier spots) — the wording below must not
  // cross into "you should have pressed <ability>".
  // Role-neutral wording (spec §1d, GH #59): the reference population is now
  // "players of the same role in this bracket", not "healers" — this same
  // legend entry covers a DPS owner's crossing once the dps reference cells
  // exist (`cellKey` already carries the role, e.g. `3v3|dps|>=20%`).
  "crisis-no-response": `- "crisis-no-response": at facts.t the player's (facts.unit) own HP fell to facts.hpPct% while taking facts.dmg2sPct% of max HP in the 2 s up to that HP reading (never later than the facts.t second) from facts.attackers attacker(s) (enemy burst cooldown active: facts.burst), and for the next 3 seconds did not answer it by this measure — no self-heal that reached 15% of max HP (facts.selfHealPct% landed from facts.selfHealCasts self-heal casts — at facts.dampeningPct% dampening, when facts.dampeningPct is present), no personal wall, no external, no CC/root/interrupt on an enemy, no kiting. The player could act for at least 1 s of those 3 seconds (not crowd-controlled, silenced or locked out by a kick for all of them) and was alive through the window. Outcome reference for this bracket and damage level (cell facts.cellKey; fellBack=yes means a coarser bracket-wide cell; facts.refOutcome names the outcome that was counted (in Solo Shuffle it is "a teammate (or the healer) died within 15 s", because the kill target is often a teammate; elsewhere "this player died within 10 s") — write that outcome in words, never as a code token; facts.refOutcomeKey is that code token, carried for checks only — never write it). For DPS the counted outcome is always "this player died within 10 s" (DPS are the kill target); for healers in Solo Shuffle it is a teammate's death within 15 s. Players of the same role in this bracket who did NOT respond within 3 s saw that outcome facts.refDeathNoResp% of the time (n=facts.refNNoResp); players of the same role who DID respond saw it facts.refDeathResp% of the time (n=facts.refNResp). Among players of the same role who DID respond here, the most common answers were facts.refTop (a "proc" entry means a low-HP talent such as Well-Honed Instincts or Nature's Guardian fired on its own, with no button behind it; a "cheatDeath" entry means Cauterize / Purgatory / Defy Fate / Last Resort / Cheat Death converted a killing blow — the crisis reached the death line and the talent, not the player, answered it; a "carriedHeal" entry means a HoT placed earlier kept ticking). These are descriptive contrasts, not causal proof — responding players may have been in easier spots. CITE the numbers; do NOT turn them into "you should have pressed <ability>".`,
};

/** Advice repair 02 (C9): beside a cd-waste row of a round cut before its
 *  log ended — "never cast" has the reading's own end. */
const CD_WASTE_READ_SCOPE_LEGEND_NOTE =
  " facts.readTo = the second this prompt's reading of the round stops (the round was over there) while the log ran on to facts.logRanTo: \"never cast\" is up to facts.readTo only — nothing after it is read, the player may have pressed it later, so do not call it unused for the whole match.";

function legendLines(
  map: Record<string, string>,
  candidates: CandidateEvent[],
) {
  const present = new Set(candidates.map((c) => c.type));
  const readTo = candidates.some(
    (c) =>
      c.type === "slow-defensive-response" &&
      (c.facts as Record<string, unknown> | undefined)?.pressuredReadToT !==
        undefined,
  );
  return Object.entries(map)
    .filter(([type]) => present.has(type))
    .map(([type, line]) => {
      const text = readTo ? line : line.replace(PRESSURED_READ_TO_LEGEND_NOTE, "");
      return type === "cc-avoidable" ? { cc: text } : text;
    });
}

/** P1/P2 起爆候选(2026-08-15,Task 4 特性开关接线,BACKLOG #26 raw-streams
 * 计划 Task 3 追加 mana-pressure / Task 4 追加 mana-efficiency): legend for
 * each feature-flagged candidate type, gated on the SAME
 * `CANDIDATE_TYPE_FLAGS` field the menu assembly (candidateFindings.ts's
 * `teamPlayEvents`) gates emission on — one source of truth for "is this
 * type live" (CLAUDE.md shared-predicate rule), not a second copy of the
 * flag values re-derived here. Also gated on presence in `candidates`, same
 * as `legendLines` above, so a match where the flag is on but this
 * particular type never fired doesn't pay legend bytes for a type the menu
 * doesn't contain — the wiring already guarantees presence implies the flag
 * is on, so this is a defense-in-depth check, not a second independent gate
 * that could disagree with it. The original four P1/P2 flags default true
 * (Task 9, user-ruled full launch) — each entry's rendering follows its own
 * flag's current value independently, so `newCandidateLegendLines` below is
 * a per-type filter, not an all-or-nothing switch. (The mana-pressure/
 * mana-efficiency entries were decommissioned to primitives 2026-08-21 —
 * BACKLOG #26 declined, successor #33.) */
const NEW_CANDIDATE_LEGENDS: Record<string, string> = {
  "missed-sync-window": `- "missed-sync-window": the enemy healer facts.healer sat in hard CC (facts.cc, DR: facts.dr) for facts.durationS seconds (from facts.t to facts.windowEndT) while your team had facts.readyCds ready and none entered the window (a press up to 2 s before the lock counts as entering). Each entry of facts.readyCds says whose cooldown it is: "X (yours)" is the player's own, "X (Name's)" is the teammate of that name's (the name the loadout lists) — a teammate's cooldown was that teammate's to press, so say whose it was and never write that the player held it. A control of the healer's own that a reflect sent back onto it is a lock too (its [REFLECTED] line says who sent it back); no one on your team cast it. facts.cc names every control of the lock in order ("A→B" = a chain, "A ×2" = the same control twice in a row), and facts.durationS is the whole lock's length rounded to the second ("<1" = under half a second) — for a single control the same number the lock's [CONSEQ] line prints ("enemy healer … in <control> for Ns"), for a chain the chain's whole span (each control's own length is on its line). facts.t and facts.windowEndT are the timeline seconds the lock began and ended in; they are floored, so their difference can be one off facts.durationS — quote facts.durationS as the length. A lock the round ended on stops at the round's end (facts.endedBy = "the round's end"). facts.alsoHeldAt, when present, lists later healer locks (rendered seconds) that were themselves missed windows with the same cooldowns still held — a later lock the owner's own cooldowns went into is not a missed window and is not listed, so it is not every lock they were held through; one hold decision, stated once; do not write a separate finding for each lock. Syncing with the lock is the trigger — facts.enemyMinHpPct, when present, is only an accelerator fact; do NOT require low enemy HP before recommending the burst. facts.enemyMinHpPct = the lowest HP any enemy reached inside the window (facts.enemyMinHpUnit), not the healer's — the true minimum, read as the lock's [CONSEQ] line reads its lows, so it can sit below every [STATE] number of the window. facts.pressedAfter: the CD went out that long after the lock ended; coach the delay, not a missing burst. A press followed by "(refused: X)" went out and the game refused it (X = the log's miss type: IMMUNE, MISS, DODGE …), so nothing of it ran; "(refused: X; cooldown spent)" / "(refused: X; cooldown not spent)" adds, where the log decides it, whether the press still cost its cooldown. facts.readyFrom: when a listed CD came back from cooldown, relative to the lock start (+ = mid-lock, - = just before it). facts.holderCc: when that CD's holder was hard-CC'd / silenced / locked out, disarmed (only for a cooldown that needs a weapon) or in their own flight (Deep Breath, Breath of Eons, Dream Flight), relative to the lock start. Corpus reference (n=facts.refN eligible healer-lock windows in this game mode, facts.cellKey — a game mode, not a rating tier): an enemy died within 15 s of the window opening facts.refKillEntered% of the time when an offensive cooldown entered it vs facts.refKillUnentered% when none did — descriptive contrast, not causal proof; cite the numbers, do not invent others. Coach pressing offensive cooldowns the moment a hard-CC lock on the healer opens. facts.endedBy, when present, is what ended the lock early: the healer's trinket or break ability, a dispel, the round's end, a control immunity another unit put on the healer as the control came off ("control immunity: X (who)"), or damage — "damage — breaking hit: X (who)" names the ONE hit the log's break line names, the hit that landed as the control came off. The log does not say what the damage before it did, so do not present that spell (often a DoT tick or a proc) as the cause of the break; say damage broke the lock and, if you name the hit, call it the breaking hit. When the breaking hit was your own team's, the lesson is damage going into a locked healer, not only the missing burst. facts.enteredNextLock, when present: a listed CD's first press after this lock entered the NEXT lock on the enemy healer (the press second, that lock's seconds and its CC; "entered" as above — pressed inside it, up to 2 s before it, or still running when it began) — say the CD went into that lock instead of this one; do not write that it was never used. facts.priorPress, when present: a cooldown your team pressed before this lock ("X at S (refused: …)" = pressed at timeline second S, with the refusal marker above) whose window would have reached into this lock had the game not refused it — it was pressed, not held, and it entered nothing; whose it was is on its own press line. facts.setupBy, when present, says the lock was the player's own control ("you", or "you (X)" when the player cast only X of the chain): participation alone does not establish who opened or extended this lock — facts.readyCds says whose each ready cooldown is, so say whose control it was before whose burst was missing. facts.alsoHeldSetupBy, when present, gives the same reading for the locks of facts.alsoHeldAt the player set up ("74: you", or "74: you (X)"). Neither fact changes the reference numbers. facts.refusedInLock (when present): the player's own listed cooldowns pressed inside this lock or one of facts.alsoHeldAt that did not go out, with the reason the log gives ("110: Volley +1.2s (not ready yet)" = the lock that began at 110, 1.2 s in; "not ready yet" is also the global cooldown's answer; "its cast bar began and was stopped" = the cast was started and did not finish) — a try, not a hold: say so, and that it did not go out in that lock unless a later entry shows it did. facts.ownerFollowUpCc (when present): the player's own control on the same healer right after this lock ("Blinding Sleet +0.5s (1s)" = 0.5 s after the lock ended, lasting about 1 s, rounded as the control lines round) — a separate lock, not part of this one's length.`,
  // cd-hoarded (2026-08-30 rewrite, GH #34, decision-point shaped): facts
  // changed from the retired window-shaped predicate (facts.lateS/facts.
  // crisisT/facts.castT/facts.unresolved are gone) to a crisis-decision-point
  // shape with a corpus outcome reference, same discipline crisis-no-response
  // already established (descriptive contrast, never a causal claim, never
  // "you should have pressed <ability>").
  "cd-hoarded": `- "cd-hoarded": at facts.t facts.crisisUnit fell to facts.crisisHpPct% while taking facts.dmg2sPct% of max HP in the 2 s up to that HP reading, never later than the facts.t second (facts.own="yes" means it was the player's own HP crossing; "no" means a teammate's) — the cooldown ledger listed defensive options (facts.readyCds). No successful use by the player for facts.crisisUnit was recorded in ${CD_HOARD_RESPONSE_S} s or the shorter facts.windowS if present (death or round end). State the actual window. Offsets are from facts.t unless specified. Cooldown readiness and time outside control do not establish resources, reach, sight or castability. Corpus reference (n=facts.refN friendly crises with a ready defensive): the crisis unit died within 10 s facts.refDeathHeld% of the time when the ready cooldown was held vs facts.refDeathSpent% when it was spent within ${CD_HOARD_RESPONSE_S} s. This is a descriptive contrast, not causal proof, and it does not identify WHICH cooldown mattered — cite the numbers, do not prescribe a specific button.`,
  "kick-priority-missed": `- "kick-priority-missed": at facts.t the enemy healer facts.healer hardcast facts.heal (facts.castS s) while the player's kill target facts.target sat at facts.targetHpPct% HP, inside facts.target's defenseless span facts.windowFrom–facts.windowTo (none of facts.target's OWN major defensives up or ready, and no external on them; a teammate's external that was ready with no successful cast logged — Blessing of Sacrifice, Pain Suppression — does not end the span). The KILL WINDOW lines inside that span are the team's bursts and the cast can fall between them; never say it came during a burst unless a KILL WINDOW line covers facts.t. Where that cast went is a rendered fact, not an assumption: facts.healK k landed on the kill target (when facts.healCasts is present, that many casts of facts.heal finished together — an instant one right behind the hardcast — and the amount on this line, facts.healK or the one inside facts.healedWhom when the heal went to another unit, is their sum, not one cast's heal) and facts.healedWhom says the recipient ("target", another unit with its amount, or "none" — the log does not record a cast's target before it lands, so never write that the heal was "on" the kill target unless facts.healedWhom is "target"). The player's interrupt facts.kick (range facts.kickRangeYd yd) was off cooldown, the player had a castable stretch inside the cast and could reach the healer from facts.distanceYd yd at cast start (when facts.kicker is present instead, the kick is the player's pet's — facts.kicker names it, "X's Felhunter" — and facts.kickerYd is the PET's distance at cast start, not the player's: the castable stretch and the reach were the pet's; when facts.reachYd is present facts.kick is a melee kick and the player stood outside its range at cast start: they were free to run into melee during the cast from up to facts.reachYd yd, so say they could have closed in, never that they were in range; when it is absent they were within the kick's range), and nobody kicked it (facts.othersFeasible names teammates who could also have; "none" otherwise). Corpus reference (n=facts.refNCompleted completed / facts.refNInterrupted kicked casts in this state): facts.refContrast — copy that sentence as-is; both figures are DEATH rates (not survival) and the kicked figure is the higher one (facts.refDeathInterrupted and facts.refDeathCompleted are the same two percentages on their own: kicked, completed). facts.kickNeverUsed=yes = the player had not cast facts.kick in this round before that heal started ("no" = they had). facts.kickReadyForS (absent when the kick was never used in the round, or has charges and never ran out of them) is how many seconds the player's kick had been off cooldown when the cast started. Choose the framing from it — there is no cut-off: a kick that had only just come back is a reaction / tracking-the-cast-bar lesson (be ready to press it the moment it returns), not a priority lesson; a kick that had been ready for a long time, or was never used, is a habit lesson (watch the enemy healer's casts during your kill window). Say the kick was spent elsewhere only when a rendered line shows where the previous kick went; facts.kickReadyForS alone never says where. facts.youChannelling (when present) is what the player was hard-casting or channelling while facts.heal was being cast. When facts.kicker is absent the kick is the player's own: an interrupt is off the global cooldown but pressing it would have cut that cast or channel (and, for a melee kick from outside its range, meant walking over) — say what the kick would have cost. When facts.kicker is present the kick is the pet's own action: commanding it does not stop the player's cast or channel, so never write that the kick would have cut it or cost it — facts.youChannelling then only says what the player was busy with. Either way, never write that the player was idle or doing nothing. Always keep it a descriptive contrast — never "this heal decided it", never that this kick would have killed them.`,
  "kick-priority-team": `- "kick-priority-team": at facts.t the enemy healer facts.healer hardcast facts.heal (facts.castS s) while the kill target facts.target sat at facts.targetHpPct% HP inside facts.target's defenseless span facts.windowFrom–facts.windowTo (none of facts.target's OWN major defensives up or ready, and no external on them; a teammate's external that was ready with no successful cast logged — Blessing of Sacrifice, Pain Suppression — does not end the span); facts.healK k landed on the kill target (facts.healedWhom says the recipient: "target", another unit with its amount, or "none" — the log does not record a cast's target before it lands, so never write that the heal was "on" the kill target unless facts.healedWhom is "target"; when facts.healCasts is present, that many casts of facts.heal finished together — an instant one right behind the hardcast — and the amount on this line, facts.healK or the one inside facts.healedWhom, is their sum, not one cast's heal). The player is not shown able to kick it — facts.ownerWhy says why: "no interrupt"; "on cooldown (Ns)"; "locked" = no castable stretch long enough inside the cast; "out of range (N yd)"; "rooted through the cast (N yd)" = a melee kick that was ready and castable while the player could not move for the whole cast; a trailing "X's Felhunter" inside those parentheses = the player's kick is their pet's, and the lock or the N yd is the pet's, not the player's; "unknown" = none of those held and the log still does not establish that the player could have kicked it (no position reading, an interrupt the log does not confirm the player has, or the heal landed before its full cast time and left too little) — on an "unknown" line say it is not known whether the player could kick, never that they could not. A teammate could — facts.teammates lists who, with their distance at cast start ("X's Felhunter N yd" = X's pet throws that kick and N is the pet's distance, not X's) — and nobody did. Corpus reference (n=facts.refNCompleted completed / facts.refNInterrupted kicked casts in this state): facts.refContrast — copy that sentence as-is; both figures are DEATH rates (not survival) and the kicked figure is the higher one (facts.refDeathInterrupted and facts.refDeathCompleted are the same two percentages on their own: kicked, completed). Phrase ONLY as communication ("call the kick", "ask X to save the kick for the healer's hardcasts"), never as something the player should have pressed. When two kick-priority-team lines are cited, keep each line's facts.t / facts.ownerWhy / facts.teammates / facts.healedWhom with its own timestamp — never merge two events into one sentence.`,
  "backlash-dispel": `- "backlash-dispel": at facts.t the player dispelled facts.debuff (facts.stacks stack(s)) off facts.target while the target sat at facts.targetHpPct% HP. Removing this debuff punishes the DISPELLER (facts.backlash; landed: facts.backlashLanded): damage taken by the dispeller facts.selfDmgTrend and their healing output facts.healTrend, both over the 4 s before → 4 s after the dispel (the trend strings already state the direction — copy them verbatim); the same cast also removed: facts.coRemoved. When facts.cdCcSpell is present, facts.cdCcSpell then landed on facts.cdCcTarget at facts.cdCcT for facts.cdCcDurationS s (DR facts.cdCcDr) with every cleanse still on cooldown for facts.cdCcBlockedS s of it (Mass Dispel is left out of that count; it may have been ready). Corpus reference (n=facts.refN dispels of this debuff in this HP stratum, dispelled vs left on — an observed difference, not a measured effect of the dispel; facts.refKey is the reference row's lookup key, never a number to cite): the caster's damage over the next 15 s was ≈facts.refRemovedK k lower when it was dispelled, the dispeller's healing over 4 s ≈facts.refHealLostK k lower, damage taken by the dispeller over 4 s ≈facts.refBacklashDmgK k higher, and hard CC on the team that nobody could dispel inside the 8 s cooldown ≈facts.refCcExposureS s longer. Coach the tradeoff as a contrast ("at this HP, dispels of this debuff came out behind on balance in the corpus; the 8 s cooldown is the part players forget") — never "the dispel cost you X", never that the dispel caused a death.`,
  "backlash-dispel-window": `- "backlash-dispel-window": at facts.t facts.debuff sat on facts.target (facts.targetHpPct% HP, facts.dots of that caster's DoTs ticking on them) with the player's cleanse ready, and no dispel came. facts.reason="worth": this is the one stratum where dispelling paid off in the corpus (n=facts.refND dispelled vs facts.refNL left on: a friendly died within 15 s facts.refDeathDispelled% vs facts.refDeathLeft% of the time, net ≈+facts.refNetK k) — the target went on to take facts.casterDmgAfterK k from that caster over the next 15 s. facts.reason="immune": the player was under facts.immuneBuff, which blocks the facts.backlash, so the dispel was free of its CC cost (corpus, dispels under an immunity at this HP: n=facts.refND dispelled vs facts.refNL left on, a friendly died within 15 s facts.refDeathDispelled% vs facts.refDeathLeft% of the time, net ≈+facts.refNetK k). This is an ALTERNATIVE-LINE suggestion, not a mistake claim: phrase it as "this was a window where dispelling was worth it", never "you should have" / "this cost you".`,
};

function newCandidateLegendLines(candidates: CandidateEvent[]): string[] {
  const present = new Set(candidates.map((c) => c.type));
  return Object.entries(NEW_CANDIDATE_LEGENDS)
    .filter(([type]) => {
      if (!present.has(type)) return false;
      const flag = CANDIDATE_TYPE_REGISTRY[type]?.flag;
      if (flag && !CANDIDATE_TYPE_FLAGS[flag]) return false;
      return true;
    })
    .map(([type, line]) =>
      type === "cd-hoarded" ? line + crisisNotes(candidates) : line,
    );
}

// ACCURACY NOTE (2026-07-15 A/B evidence): the HARD RULES below — event-id
// menu, placeholder-only numbers, causation ban — are this prompt's version
// of the responder ACCURACY DISCIPLINE that a blind A/B measured at
// accuracy +0.71 [0.43, 1.00] (p=0.004, 42/42 claims verified) for the
// free-text eval coach. Do not weaken these constraints without an A/B.
export function buildFindingsPrompt(
  candidates: CandidateEvent[],
  richContext: string,
  specName: string,
): string {
  return renderFindingsPrompt(findingsPromptParts(candidates, richContext, specName));
}

/** Named sections let offline comparisons use the same renderer without
 * searching player input for translated instructions or schema text. */
export function findingsPromptParts(
  candidates: CandidateEvent[],
  richContext: string,
  specName: string,
) {
  const menu = candidates
    .map((c) => {
      // Check after all spreads and folded-window rewrites. Node runs the
      // evaluator and tests. Desktop must still render on schema drift.
      const kind = MENU_KIND_BY_TYPE.get(c.type);
      if (kind) {
        for (const key of Object.keys(c.facts)) {
          if (MENU_FACT_KEYS[kind].has(key)) continue;
          const message = `unknown menu fact in ${kind}`;
          if (typeof process !== "undefined" && process.versions?.node &&
              (!process.versions.electron || process.env.VITEST))
            throw new Error(`${message}: ${key}`);
          console.warn(message);
        }
      }
      // Events with a time-specific fact show it; whole-round observations
      // (e.g. cd-waste) have no `t` fact — showing "t=0s" would tempt the model
      // to write {{t}}, which then resolves to nothing and gets discarded.
      const when = isTimedCandidate(c) ? `${MENU_FIELDS.time}${c.facts.t}s` : `${MENU_FIELDS.time}whole-round`;
      return (
        `${menuRowHead(c)} ${when} ${MENU_FIELDS.units}${c.unitNames.join("/")}` +
        ` ${MENU_FIELDS.facts}${serializeFactsBlock(c.facts)}}`
      );
    })
    .join("\n");
  const body = [
    // The count follows the menu (L07, user ruling 2026-10-11): the sentence
    // and its selection rules live in findingsCount.ts, keyed on the number
    // of events a finding can cite.
    findingsPromptHead(specName, citableEventCount(candidates)),
    ``,
    `Match context (for reasoning about the arc — do NOT cite anything not in the event menu):`,
    richContext,
    ``,
    EVENT_MENU_HEADER,
    menu || "  (none)",
    ``,
    EVENT_LEGEND,
    ...decisionLines(candidates),
    // death-kill F-D1: only when the menu has a death (2v2 menus never do),
    // and without the enemy-death clause — kill review is retired (GH #18
    // ruling d), so the menu never carries a side=enemy death
    ...legendLines(
      {
        death: `- "death": one of YOUR team's players died (facts.unit names them; facts.side=friendly); enemy deaths are timeline context only.`,
      },
      candidates,
    ),
    // FT-T15 ⑧ / M5 (user ruling 2026-10-10). "this round": cdNeverSpent
    // reads the round's own cooldown ledger, and on the 605 capture 501 of
    // 779 Solo Shuffle cd-waste rows name a spell the same player pressed in
    // another round of that match. Conditional, like every other per-type
    // legend: it used to print on all 3,520 prompts, 692 of which carry a
    // cd-waste row.
    // X1 (user ruling 2026-10-11): the shared-cooldown sentence prints only
    // beside a row that names one (40 of the 692 on that capture).
    ...legendLines(
      {
        "cd-waste": `- "cd-waste": a major defensive cooldown the player never successfully cast in this round (facts.spell names it; facts.unit is the player) — the round this prompt covers: in Solo Shuffle each round has its own prompt, and the player may have pressed it in another round of the match. This is a whole-round observation with no timestamp.${
          candidates.some((c) => c.type === "cd-waste" && c.facts.readTo)
            ? CD_WASTE_READ_SCOPE_LEGEND_NOTE
            : ""
        }${
          candidates.some(
            (c) =>
              c.type === "cd-waste" &&
              cdWasteSpellNames(c.facts.spell ?? "").shared,
          )
            ? CD_WASTE_SHARED_LEGEND_NOTE
            : ""
        }${COST_NORM_LEGEND_NOTE}${ATTEMPTED_LEGEND_NOTE}`,
      },
      candidates,
    ),
    // Legends for DPS-owner event types are emitted only when the menu
    // contains that type -- a healer menu has none of them, so the healer
    // prompt stays byte-identical (D2).
    ...legendLines(CHAIN_LEGENDS, candidates),
    ...legendLines(DPS_LEGENDS, candidates),
    ...(candidates.some(
      (c) => c.type === "kick-eaten" && c.postKickTiming,
    )
      ? [
          "- On a kick-eaten row, facts.t dates the interrupt. A follow-up in facts.postKick has its own delay. Quote that field or describe the sequence without a number. Never date the later spell with the kick timestamp, including indexed t1 or t2.",
        ]
      : []),
    ...(candidates.some((c) => c.facts.rangeEvidence)
      ? [
          "- facts.rangeEvidence describes sampled limits during the response window. Readiness alone does not prove reach, sight or area coverage. A blocked sample cannot rule out a different moment. Do not claim a specific cast was possible.",
        ]
      : []),
    ...(candidates.some((c) => c.facts.redirectedHits)
      ? [
          "- facts.redirectedHits counts logged damage transfers during the linked effect. Mention this protection. Neither high initial HP nor the count establishes whether the cast was necessary or wasted.",
        ]
      : []),
    ...newCandidateLegendLines(candidates),
    ``,
    `HARD RULES:`,
    `- Reference only event ids from the menu (in "eventIds"). Never invent an event.`,
    `- Write NO digits at all in "explanation". Every number must be a {{key}} placeholder drawn from the referenced events' facts (e.g. {{t}}). For counts or durations you have no placeholder for, use words ("twice", "briefly", "early", "a few globals") — never a raw number. An explanation containing any bare digit will be discarded.
- When ONE finding cites MULTIPLE events, indexed placeholders are always available, numbered by your eventIds order: {{t1}} = first event's t, {{t2}} = second event's, {{duration2}}, {{cc1}}, ... Use them whenever the events share a fact key — a bare {{t}} across events with DIFFERING t values is ambiguous and gets the finding discarded.`,
    // GH #70 (user 2026-09-19 / 2026-09-24; agy review concurred): the old
    // blanket "do NOT assert causation" also forbade what the log plainly
    // shows (a kick ended that cast; the team dropped while the healer was
    // locked). Observable consequences and the reason behind advice are
    // allowed; outcome attribution, certain counterfactuals about THIS match
    // and states the context does not show stay banned. Probe (40 rounds × 2
    // arms): the overreach class ("nobody could heal you" over a span with no
    // HP drop) was B's main failure — hence the third NEVER.
    `- You MAY state an observable consequence the match context shows: a kick on a cast bar meant that cast never landed (not a kick-eaten with phase=channel — that spell had already gone out); while a healer was kicked or CC'd a teammate dropped as an OBSERVED CONSEQUENCES line states; an opponent trinketed out of your CC. You MAY give the reason behind advice ("split the two defensives so each covers one burst").`,
    `- NEVER pin a death, loss or win on one event ("led to the death", "cost you the round", "that's why you lost"); NEVER claim what would certainly have happened in this match ("had you pressed it you would have lived"); NEVER infer a state the context does not show ("nobody could heal you", "only X kept you alive", "you had no choice but") — when an OBSERVED CONSEQUENCES line says no teammate dropped and names no death, do not say the team suffered.`,
    // GH #77 (user rulings 2026-09-19 / 2026-09-24): a [PEEL OPTION] line is a
    // feasible, unused instant CC on the main attacker before a death — an
    // additional option to offer, never a verdict about the death.
    `- A PEEL OPTIONS line may be offered as an additional way to take pressure off ("the rogue was in range and Hammer of Justice was ready for several seconds — a stun there is another way to buy space"). It is NOT a mistake and NOT the reason anyone died: never say using it would have saved them, never call not using it an error, and never extend it to other moments of the match.`,
    // GH #77 part 2 (user 2026-09-24, three codex astra rounds): CC USE counts
    // and [CC BOOKMARK] lines point at moments to review — never a missed cast.
    `- A CC USE [CC BOOKMARK] only points at a moment worth reviewing ("worth a look at whether Blind on their healer fit your go there"). It is NOT a missed cast and NOT a mistake: never say the player should have cast it, never count bookmarks against them, and never call the player passive or aggressive from the CC USE counts.`,
    // GH #69 (user 2026-09-24): a [FORCED TRINKET] line credits the owner's
    // follow-up landing right after an enemy trinket — observed timing only.
    `- A QUICK FOLLOW-UPS [FORCED TRINKET] line may be credited as observed ("right after their trinket went, your Fear landed and held"). Credit only that timing: not forcing the trinket (the team's attempt), not reacting to it, not a "full" CC, and never a kill or a win.`,
    // GH #103 class B (2026-09-23): 14 of 32 universal claims in the Opus 5.5
    // baseline were contradicted by the prompt ("the only big cooldown you had
    // left was Spirit Link" beside a [RES] listing Astral Shift and Nature's
    // Swiftness ready). Same rule as the responder's EXCLUSIVITY DISCIPLINE.
    `- No exclusive or universal claims ("the only cooldown left", "nothing left", "every save was spent", "free the whole time") unless the match context shows nothing else ready and nothing breaking that span; otherwise name the alternatives or drop the universal word.`,
    ``,
    `Example explanation: "You went down at {{t}}s; consider holding the trinket for the first swap and using your wall a beat earlier." (numbers only via placeholders; no outcome attribution)`,
    ``,
    ...decisionReview(candidates),
  ];
  return {
    body,
    fields: `Output ONLY a JSON array: [{ "eventIds": string[], "severity": "high"|"med"|"low", "category": ${CATEGORY_UNION}, "title": string, "explanation": string`,
    category: `"category" must be EXACTLY one of those slugs (lowercase, English) regardless of the reply language — it is a stable aggregation key, not display text.`,
  };
}

export type FindingsPromptParts = ReturnType<typeof findingsPromptParts>;
export function renderFindingsPrompt(parts: FindingsPromptParts): string {
  return [
    ...parts.body.map((line) => typeof line === "string" ? line : line.cc),
    parts.fields + " }]",
    parts.category,
  ].join("\n");
}
