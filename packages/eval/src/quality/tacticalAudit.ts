import { readyKitNames } from "@gladlog/analysis/src/analysis/decisionEvidence";
import { fmtFactTime } from "@gladlog/analysis/src/analysis/factFormat";
import type {
  CandidateEvent,
  Finding,
} from "@gladlog/analysis/src/analysis/types";
import { REACTION_WINDOW_S } from "@gladlog/analysis/src/utils/cooldowns";

export interface Action {
  at: number;
  line: number;
  kind: string;
  src: string;
  dst: string;
  id: string;
  name: string;
  miss?: string;
  controlRejected?: boolean;
}
export interface Evidence {
  owner: string;
  actions: readonly Action[];
  enemies: ReadonlySet<string>;
  controls: readonly {
    id: string;
    from: number;
    to: number;
    blocks: (spell: string, at: number) => boolean;
  }[];
  forbidden: (spell: string, target: string, at: number) => boolean;
}
type Lane = "eligibility" | "window" | "response" | "knowledge" | "effect";
interface Signal {
  lane: Lane;
  reason: string;
  witnesses: Action[];
  detail: string;
}
const cast = "SPELL_CAST_SUCCESS",
  apply = "SPELL_AURA_APPLIED",
  remove = "SPELL_AURA_REMOVED",
  fail = "SPELL_CAST_FAILED",
  start = "SPELL_CAST_START";
const last = <T>(xs: T[]) => xs.at(-1);
const atMs = (e: CandidateEvent) => Math.round(e.t * 1000);
const victim = (e: CandidateEvent) =>
  /^(?:death-setup|death):([^:]+):/.exec(e.id)?.[1];
const mentions = (s: string, a: Action) =>
  a.name.length > 2 && s.toLowerCase().includes(a.name.toLowerCase());

// These are review leads, never a verdict about player skill. Each recognizer
// needs both an assertion in the answer and independent cited round evidence.
function inspect(c: Evidence, e: CandidateEvent, text: string) {
  const { owner, actions, enemies, controls } = c;
  const signals: Signal[] = [];
  // Keep measured constraints even when the prose cannot be classified.
  // These observations must never change the finding's review status.
  const observations: Signal[] = [];
  function observe(
    matches: boolean,
    lane: Lane,
    reason: string,
    witnesses: Action[],
    detail: string,
  ) {
    const measured = { lane, reason, witnesses, detail };
    observations.push(measured);
    if (matches) signals.push(measured);
  }
  const add = (
    lane: Lane,
    reason: string,
    witnesses: Action[],
    detail: string,
  ) => {
    signals.push({ lane, reason, witnesses, detail });
  };
  const t = atMs(e),
    target = victim(e),
    f = e.facts;
  const end =
    e.type === "death-setup" ? Math.round(Number(f.deathT) * 1000) + 100 : t;
  const near = actions.filter((a) => a.at <= end && a.at >= end - 15000);
  const mine = near.filter((a) => a.src === owner);

  function eligibility() {
    // Target restrictions must be evaluated on the recipient, just BEFORE
    // the first control, not on the caster or at the later death.
    if (e.type === "death-setup" && target && f.kind === "healer-locked") {
      const onset = controls.find(
        (iv) => Number(fmtFactTime(iv.from / 1000)) === Number(f.chainFrom),
      );
      if (
        onset &&
        near.some(
          (a) =>
            a.kind === apply &&
            a.at === onset.from &&
            a.dst === owner &&
            a.id === onset.id,
        )
      ) {
        for (const [spell, name] of [
          ["1022", "Blessing of Protection"],
          ["204018", "Blessing of Spellwarding"],
          ["633", "Lay on Hands"],
        ]) {
          if (!c.forbidden(spell, target, onset.from - 1)) continue;
          // Mere inventory in an earlier sentence does not recommend a
          // specific external. Require its name inside the proposed action.
          const proposed =
            /before|first|early|preempt/i.test(text) &&
            !/(?:forbearance|unavailable|cannot use|can.t use)/i.test(text) &&
            text
              .split(/[.!?]/)
              .some(
                (sentence) =>
                  sentence.includes(name) &&
                  /(?:^|[,;:])\s*(?:press|use|cast|apply|give|put|commit|spend)\b/i.test(
                    sentence,
                  ) &&
                  !/\b(not|never|avoid|don't|cannot)\b/i.test(sentence),
              );
          const aura = last(
            actions.filter(
              (a) =>
                a.dst === target &&
                a.id === "25771" &&
                a.at < onset.from &&
                a.kind === apply,
            ),
          );
          if (aura)
            observe(
              proposed,
              "eligibility",
              "recipient-forbearance",
              [aura],
              name + " at " + (onset.from - 1) + "ms",
            );
        }
      }
    }
    if (target) {
      for (const a of mine.filter(
        (a) => a.kind === cast && a.id === "8936" && a.dst === target,
      )) {
        const proc = mine.find(
          (b) =>
            b.kind === remove &&
            b.id === "69369" &&
            b.dst === owner &&
            Math.abs(b.at - a.at) < 100,
        );
        if (proc)
          observe(
            mentions(text, a) &&
              !/(?:do not|don.t|need not|no need to) (?:stand still|stop moving)/i.test(
                text,
              ) &&
              /(?:stand still|stop moving|stationary)[^.?!]*instant/i.test(
                text,
              ),
            "eligibility",
            "instant-movement",
            [a, proc],
            "Instant Regrowth consumed Predatory Swiftness",
          );
      }
    }
  }
  function window() {
    // Compare the proposed trigger to the spell's observed evasion span.
    if (e.type === "death-setup") {
      const hit = near.find(
        (a) =>
          a.kind === apply &&
          a.dst === owner &&
          a.name === f.cc &&
          Math.abs(a.at - t) < 100,
      );
      const begin =
        hit &&
        last(
          near.filter(
            (a) =>
              a.src === hit.src &&
              a.kind === start &&
              a.name === hit.name &&
              a.at < hit.at,
          ),
        );
      const phase =
        begin &&
        last(
          actions.filter(
            (a) =>
              a.src === owner &&
              a.dst === owner &&
              a.kind === apply &&
              a.id === "408558" &&
              a.at < begin.at,
          ),
        );
      const off =
        phase &&
        actions.find(
          (a) =>
            a.src === owner &&
            a.dst === owner &&
            a.kind === remove &&
            a.id === phase.id &&
            a.at > phase.at,
        );
      if (
        begin &&
        hit &&
        phase &&
        off &&
        off.at < begin.at &&
        hit.at - begin.at > off.at - phase.at
      )
        observe(
          !/(?:don.t|do not|avoid) (?:use )?Fade/i.test(text) &&
            /Fade[^.?!]*(?:starts? casting|begins? casting|cast starts?)/i.test(
              text,
            ),
          "window",
          "protection-ends-before-impact",
          [phase, off, begin, hit],
          "Observed evasion " +
            (off.at - phase.at) +
            "ms vs incoming cast " +
            (hit.at - begin.at) +
            "ms",
        );
    }
    if (
      e.type === "healing-gap" &&
      /free of (?:CC|control)|no crowd control/i.test(text)
    ) {
      for (const block of controls.filter((iv) => iv.from <= t && iv.to > t)) {
        const denied = actions.find(
          (a) =>
            a.src === owner &&
            a.kind === fail &&
            a.controlRejected &&
            a.at >= t &&
            a.at < t + 1000 * Number(f.durationS) &&
            a.at < block.to &&
            block.blocks(a.id, a.at),
        );
        if (denied)
          add(
            "window",
            "control-crosses-start",
            [denied],
            "Control " + block.id + " until " + block.to + "ms",
          );
      }
    }
  }
  function response() {
    if (e.type === "death" && target === owner) {
      for (const iv of controls.filter(
        (iv) => iv.to <= end && iv.to >= end - 5000,
      )) {
        for (const success of mine.filter(
          (a) =>
            a.kind === cast &&
            a.at > iv.to &&
            a.at - iv.to < REACTION_WINDOW_S * 1000,
        )) {
          const attempt = last(
            mine.filter(
              (a) =>
                a.kind === fail &&
                a.controlRejected &&
                a.id === success.id &&
                a.at >= iv.from &&
                a.at < iv.to &&
                iv.blocks(a.id, a.at),
            ),
          );
          if (attempt)
            observe(
              mentions(text, success) &&
                /(?:as soon as|immediately|right after)[^.?!]*(?:free|stun|control)/i.test(
                  text,
                ),
              "response",
              "already-pressed-on-release",
              [attempt, success],
              "Control " +
                iv.id +
                " ended " +
                iv.to +
                "ms, response after " +
                (success.at - iv.to) +
                "ms",
            );
        }
      }
    }

    if (e.type === "cd-hoarded" && /later attempts?[^.]*control/i.test(text)) {
      const presses = actions.filter(
        (a) =>
          a.src === owner &&
          a.kind === fail &&
          a.controlRejected &&
          readyKitNames(e).includes(a.name) &&
          controls.some(
            (iv) => iv.from <= a.at && a.at < iv.to && iv.blocks(a.id, a.at),
          ),
      );
      if (presses.length && presses.every((a) => a.at < t))
        add(
          "response",
          "attempts-before-crisis",
          [presses.at(-1)!],
          "Latest matching controlled refusal precedes " + t + "ms",
        );
    }
  }
  function knowledge() {
    if (
      e.type === "death-setup" &&
      /before you (?:fly|cast|launch)[^.]*charm/i.test(text)
    ) {
      const flight = last(
        mine.filter((a) => a.kind === cast && a.name === "Deep Breath"),
      );
      const charm = near.find(
        (a) =>
          a.kind === apply &&
          a.id === "605" &&
          enemies.has(a.src) &&
          a.dst !== owner &&
          !enemies.has(a.dst) &&
          a.dst !== target &&
          a.at > (flight?.at ?? Infinity),
      );
      const begin =
        charm &&
        last(
          near.filter(
            (a) =>
              a.kind === start &&
              a.src === charm.src &&
              a.id === charm.id &&
              a.at < charm.at,
          ),
        );
      const impact =
        charm &&
        mine.find(
          (a) =>
            a.kind === apply &&
            a.id === "372245" &&
            a.dst === charm.dst &&
            a.at >= charm.at,
        );
      if (flight && begin && charm && impact && begin.at > flight.at)
        add(
          "knowledge",
          "charm-after-launch",
          [flight, begin, charm, impact],
          "Mind Control began after launch",
        );
    }

    if (e.type === "cd-waste" && f.spell) {
      const id = e.id.split(":").at(-1)!;
      const tries = actions.filter(
        (a) =>
          a.kind === fail &&
          a.controlRejected &&
          a.src === owner &&
          a.id === id,
      );
      for (const cue of actions.filter(
        (a) => a.kind === cast && enemies.has(a.src),
      )) {
        const iv = controls.find(
          (iv) => iv.from < cue.at && iv.to > cue.at && iv.blocks(id, cue.at),
        );
        const denied =
          iv &&
          tries.find(
            (a) => a.at >= iv.from && a.at < iv.to && iv.blocks(id, a.at),
          );
        if (denied && iv)
          observe(
            /before [^.?!]*control|before [^.?!]*stun/i.test(text) &&
              text.includes(f.spell) &&
              mentions(text, cue) &&
              new RegExp("\\bwhen\\b[^.?!]*" + escapeName(cue.name), "i").test(
                text,
              ),
            "knowledge",
            "cue-inside-control",
            [cue, denied],
            "Control " +
              iv.id +
              " already active at cue, " +
              iv.from +
              "–" +
              iv.to +
              "ms",
          );
      }
    }
    if (
      e.type === "death" &&
      /defensive utility first|save [^.]+ for after/i.test(text)
    ) {
      const offense = mine.find(
        (a) =>
          a.kind === cast &&
          mentions(text, a) &&
          new RegExp("\\bsave " + escapeName(a.name) + " for after", "i").test(
            text,
          ),
      );
      const later =
        offense &&
        near.filter(
          (a) =>
            a.kind === cast &&
            enemies.has(a.src) &&
            a.at > offense.at &&
            mentions(text, a),
        );
      if (offense && later?.length)
        add(
          "knowledge",
          "offense-before-cue",
          [offense, ...later],
          "Check which enemy cooldowns were visible at the press",
        );
    }
  }
  function effect() {
    if (
      e.type === "kick-eaten" &&
      f.phase === "channel" &&
      Number(f.lockout) > 0
    ) {
      const kick = near.find(
        (a) => a.kind === "SPELL_INTERRUPT" && a.dst === owner && a.at === t,
      );
      if (kick)
        observe(
          !/not (?:just |only )?a (?:channel )?tick|doesn.t (?:just )?cost|still costs/i.test(
            text,
          ) && /(?:only|costs?)[^.]*tick[^.]*instead of/i.test(text),
          "effect",
          "channel-still-locked",
          [kick],
          (f.lockedSchool ?? "School") + " lockout " + f.lockout + "s",
        );
    }
    if (
      e.type === "death" &&
      !/reflect/i.test(text) &&
      /interrupt|kick|quick stop/i.test(text)
    ) {
      for (const reflect of near.filter(
        (a) => a.miss === "REFLECT" && a.dst === target && mentions(text, a),
      )) {
        const tick = near.find(
          (a) =>
            a.kind === "SPELL_PERIODIC_DAMAGE" &&
            a.id === reflect.id &&
            a.src === reflect.src &&
            a.dst === a.src &&
            a.at > reflect.at &&
            a.at - reflect.at < 2000,
        );
        if (tick)
          add(
            "effect",
            "reflected-channel",
            [reflect, tick],
            "Damage returned to caster",
          );
      }
    }
    // A secondary heal is not evidence of a new targeted press. Use observed
    // primary casts, not inferred casts made from the heal rows.
    if (e.type === "death" && target) {
      const pair =
        /after (?:his|her|their) ([^,.;]+?),? you cast ([^,.;]+)/i.exec(text);
      if (pair) {
        const triggers = near.filter(
          (a) =>
            a.kind === cast &&
            a.src === target &&
            a.name.toLowerCase() === pair[1]!.toLowerCase(),
        );
        const spells = mine.filter(
          (a) =>
            a.kind === cast && a.name.toLowerCase() === pair[2]!.toLowerCase(),
        );
        const trigger = triggers[0],
          spell = spells[0];
        if (
          triggers.length === 1 &&
          spell &&
          spell.at < trigger.at &&
          spell.dst !== target &&
          spells.every((a) => a.dst !== target)
        ) {
          const heal = mine.find(
            (a) =>
              a.kind === "SPELL_HEAL" &&
              a.at > trigger.at &&
              a.dst === target &&
              a.name === spell.name,
          );
          if (heal)
            add(
              "effect",
              "secondary-heal-not-targeted-press",
              [spell, trigger, heal],
              "Earlier primary cast targeted another unit",
            );
        }
      }
    }
    if (
      e.type === "external-unused" &&
      /spent (?:your )?(?:globals|gcds) on/i.test(text)
    ) {
      const list = text
        .split(/spent (?:your )?(?:globals|gcds) on/i)[1]!
        .split(/[.!?]/)[0]!;
      const ally = e.id.split(":")[2];
      const heal = mine.find(
        (a) =>
          a.kind === "SPELL_HEAL" &&
          a.dst === ally &&
          mentions(list, a) &&
          !mine.some((b) => b.kind === cast && b.name === a.name),
      );
      if (heal)
        add(
          "effect",
          "heal-without-press",
          [heal],
          "No matching named cast in this window. Verify trigger before assigning a global.",
        );
    }
    if (
      e.type === "missed-sync-window" &&
      f.enteredNextLock &&
      text.includes(f.enteredNextLock)
    ) {
      const m = /^(.+) at (\d+) in the (\d+)[–-](\d+) lock/.exec(
        f.enteredNextLock,
      );
      if (m && Number(m[2]) < Number(m[3])) {
        const a = actions.filter(
          (a) =>
            a.kind === cast &&
            a.name === m[1] &&
            !enemies.has(a.src) &&
            Math.floor(a.at / 1000) === Number(m[2]),
        );
        if (a.length === 1)
          add(
            "effect",
            "activation-before-window",
            a,
            "Activation predates window at " + m[3] + "s, coverage may overlap",
          );
      }
    }
  }
  eligibility();
  window();
  response();
  knowledge();
  effect();
  return { signals, observations };
}

function escapeName(name: string) {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function auditTactics(
  c: Evidence,
  candidates: CandidateEvent[],
  findings: Finding[],
) {
  const byId = new Map(candidates.map((e) => [e.id, e]));
  if (byId.size !== candidates.length) throw Error("Ambiguous candidates");
  return findings.map((finding, index) => {
    const ids = finding.eventIds;
    if (!ids.length || new Set(ids).size !== ids.length)
      throw Error("Invalid citations");
    const reviews = ids.map((id) => {
      const event = byId.get(id);
      if (!event) throw Error("Missing citation " + id);
      return { eventId: id, ...inspect(c, event, finding.explanation) };
    });
    const signals = reviews.flatMap((r) =>
      r.signals.map((item) => ({ ...item, eventId: r.eventId })),
    );
    const observations = reviews.flatMap((r) =>
      r.observations.map((item) => ({ ...item, eventId: r.eventId })),
    );
    // Inventory citations do not identify the windows that "both" refers
    // to. Surface the missing anchors separately, never score them as hits.
    const missingAnchors =
      ids.every((id) => byId.get(id)?.type === "cd-waste") &&
      /\b(?:both|each of the|every) (?:crises|goes|windows|bursts|crisis|go|window|burst)\b/i.test(
        finding.explanation,
      ) &&
      /\binterrupt(?:ed|s)?\b/i.test(finding.explanation)
        ? ["crisis-windows"]
        : [];
    return {
      rank: index + 1,
      missingAnchors,
      observations,
      eventIds: ids,
      status: signals.length ? "review" : "unassessed",
      signals,
    };
  });
}
