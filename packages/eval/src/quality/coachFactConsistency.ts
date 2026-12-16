import { englishNameIndex } from "@gladlog/analysis";
import { SPELL_NAME_ZH_TO_EN } from "@gladlog/analysis/src/data/spellNameZhLintTable";

import {
  checkSameSecondHpConsistency,
  parseFactsBlock,
} from "./promptQualityCheck";

type Issue = { rule: string; detail: string };

type TimedRow = {
  time: number;
  tag: string;
  body: string;
  line: number;
};

type Candidate = {
  time: number;
  kind: string;
  units: string;
  fields: Record<string, string>;
};

type Evidence<T> = { value: T; source: string };

const CLOCK = String.raw`(?:\d+:\d{2}|\d+(?:\.\d+)?\s*(?:秒|s))`;
const UNIT = String.raw`(?:\d+\([^()]+\)|\d+号|你)`;
const SECONDS = String.raw`(?:秒|s)`;

function readTime(text: string): number {
  const parts = text.split(":");
  return parts.length === 2
    ? Number(parts[0]) * 60 + Number(parts[1])
    : Number.parseFloat(text);
}

function spellKey(text: string): string {
  const name = text.trim().replace(/’/g, "'");
  const gloss = name.match(/^(.+?)\s*[（(]([^()（）]+)[）)]$/);
  if (gloss && SPELL_NAME_ZH_TO_EN[gloss[2]!] === gloss[1]?.trim()) {
    return gloss[1].trim().toLowerCase();
  }
  return (Object.hasOwn(SPELL_NAME_ZH_TO_EN, name) ? SPELL_NAME_ZH_TO_EN[name]! : name).toLowerCase();
}

function unitId(text: string): string {
  return text.match(/^\d+/)?.[0] ?? text;
}

function readPrompt(lines: string[]) {
  const rows: TimedRow[] = [];
  const candidates: Candidate[] = [];
  let menu = false;
  lines.forEach((line, index) => {
    if (/^Event menu \(/.test(line)) menu = true;
    if (/^Event legend:|^HARD RULES:/.test(line)) menu = false;
    const row = line.match(/^\s*(\d+:\d{2})(?:[–-]\d+:\d{2})?\s+\[([^\]]+)\]\s+(.*)$/);
    if (row && !menu) {
      rows.push({
        time: readTime(row[1]!),
        tag: row[2]!,
        body: row[3]!,
        line: index + 1,
      });
    }
    if (!menu) return;
    const item = line.match(/^\s*- id=\S+ type=(\S+) t=(\d+(?:\.\d+)?)s units=(.*?) facts=\{(.*)\}\s*$/);
    if (item) {
      candidates.push({
        time: Number(item[2]),
        kind: item[1]!,
        units: item[3]!,
        fields: parseFactsBlock(item[4]!),
      });
    }
  });
  return { rows, candidates };
}

function rowEvidence<T>(row: TimedRow, value: T): Evidence<T> {
  return { value, source: `prompt line ${row.line}` };
}

function sameTimedActor(rows: TimedRow[], unit: string, time: number, tag: string) {
  // Timeline rows are on the whole-second render grid. A fractional answer
  // cannot be joined to a row merely because it falls in the same second.
  return rows.filter((row) =>
    row.tag === tag &&
    row.time === time &&
    row.body.startsWith(`${unitId(unit)}(`),
  );
}

function hasLandedControlSpan(row: TimedRow): boolean {
  return row.tag === "CC ON ENEMY" &&
    / ← .+? \(by [^)]/.test(row.body) &&
    /(?:\((?:still on them when the round ended, )?(?:<1|[1-9]\d*)s(?: in)?\)|ended this CC after (?:<1|[1-9]\d*)s\b)/.test(row.body);
}

/**
 * Offline checks against the evidence actually printed in buildFindingsPrompt.
 * Issues are hard contradictions in the supported shapes. The counters are
 * opportunities checked per rule, not claims of overall accuracy or recall.
 * Answer checks require explicit, separately anchored sentences.
 * Paraphrases, missing rows, ambiguous same-second evidence, approximate
 * numbers, inferred DR tiers, availability, causality and coaching judgments
 * are outside scope. Evidence-insufficient counts represent recognized shapes
 * without a unique comparable value, not errors. English rendered responses support explicit crisis HP and interrupted-skill
 * comparisons as well.
 */
export function checkCoachFacts(
  prompt: string,
  answer?: string,
): { issues: Issue[]; checked: Record<string, number> } {
  const issues: Issue[] = [];
  const present = Boolean(answer?.trim());
  const checked: Record<string, number> = {
    answerPresent: Number(present),
    answerMissing: Number(!present),
    answerClaimsRecognized: 0,
    answerEvidenceInsufficient: 0,
  };
  const count = (rule: string, n = 1) => {
    checked[rule] = (checked[rule] ?? 0) + n;
  };
  const compare = <T extends number | string | boolean>(
    rule: string,
    claim: string,
    actual: T,
    evidence: Evidence<T>[],
  ) => {
    count("answerClaimsRecognized");
    const values = new Set(evidence.map((entry) => entry.value));
    if (values.size !== 1) {
      count("answerEvidenceInsufficient");
      return;
    }
    count(rule);
    const expected = evidence[0]!;
    if (expected.value !== actual) {
      issues.push({
        rule,
        detail: `${claim} (${expected.source}: ${expected.value})`,
      });
    }
  };

  const lines = prompt.split(/\r?\n/);
  const { rows, candidates } = readPrompt(lines);
  count("promptDamageSpikeRows", rows.filter((row) => row.tag === "DMG SPIKE").length);
  for (const detail of checkSameSecondHpConsistency(lines)) {
    issues.push({ rule: "promptHpConsistency", detail });
  }
  for (const row of rows) {
    if (hasLandedControlSpan(row)) {
      count("promptLandedControlDr");
      if (/\[DR: [^\]]+ Immune\]/.test(row.body)) {
        issues.push({
          rule: "promptLandedControlDr",
          detail: `prompt line ${row.line}: a recorded landing carries DR Immune`,
        });
      }
    }
    if (row.tag === "ENEMY DEF" && row.body.includes(" | during it:")) {
      for (const segment of row.body.split(" | during it:")[1]!.split("; ")) {
        if (!/\b[1-9]\d* hits? immune\b/.test(segment)) continue;
        count("promptAttackActivityLabel");
        if (/ · damage in \d+ of \d+ s\b/.test(segment)) {
          issues.push({
            rule: "promptAttackActivityLabel",
            detail: `prompt line ${row.line}: attack-activity bins include immune attempts (${segment.split(" · ")[0]})`,
          });
        }
      }
    }
  }
  if (!present) return { issues, checked };

  for (const sentence of answer!.split(/[。；！？\r\n]+|\.(?=\s|$)/)) {
    const claim = sentence.trim().replace(/^[-*]\s+/, "");
    const timed = claim.match(new RegExp(`^(?:At\\s+|在)?(${CLOCK})(?:时)?[，,、 ]*(.+)$`, "i"));
    if (!timed) continue;
    const time = readTime(timed[1]!);
    const assertion = timed[2]!.trim();

    const hp = assertion.match(
      new RegExp(`^(${UNIT})在该秒开始时(?:的)?(?:生命值|血量)(?:为|是)(\\d{1,3})\\s*%$`, "i"),
    );
    if (hp) {
      const evidence = rows.flatMap((row) => {
        if (row.tag !== "STATE" || row.time !== time || !Number.isInteger(time)) return [];
        const token = [...row.body.matchAll(/(\d+)\([^()]+\):(\d+)\b/g)]
          .find((m) => m[1] === unitId(hp[1]!));
        return token ? [rowEvidence(row, Number(token[2]))] : [];
      });
      compare("answerGridHp", claim, Number(hp[2]), evidence);
      continue;
    }

    const englishCrisisHp = assertion.match(
      /^(you|your health|[\p{L}\w]+-[\p{L}\w-]+) (?:dropped|fell) to (\d{1,3})%(?: HP)?(?:$| (?:after|with|while)\b)/iu,
    );
    const chineseCrisisHp = assertion.match(/^你(?:的血量)?(?:掉到|降到)(\d{1,3})%$/u);
    const crisisHp = englishCrisisHp
      ? { actor: englishCrisisHp[1]!, percentage: englishCrisisHp[2]! }
      : chineseCrisisHp
        ? { actor: "you", percentage: chineseCrisisHp[1]! }
        : undefined;
    if (crisisHp) {
      const actor = crisisHp.actor.toLowerCase();
      const evidence = candidates.flatMap((event) => {
        if (event.kind !== "cd-hoarded" || event.time !== time) return [];
        const { crisisHpPct, crisisUnit, own } = event.fields;
        const sameActor = actor === "you" || actor === "your health"
          ? own === "yes"
          : actor === crisisUnit?.toLowerCase();
        return sameActor && crisisHpPct && /^\d+$/.test(crisisHpPct)
          ? [{ value: Number(crisisHpPct), source: "cd-hoarded menu event" }]
          : [];
      });
      compare("answerCrisisHp", claim, Number(crisisHp.percentage), evidence);
      continue;
    }

    const englishKick = assertion.match(
      /^(.+?) (?:interrupted|kicked) your (.+?) with (.+?)(?:,| from | about | at | after | before | while | and | for | \(|$)/i,
    );
    const chineseKick = /没有|并未|并非|未被|未遭|没被|不曾|可能|是否|如果|差点|险些|几乎|会被|应该/.test(assertion)
      ? null
      : assertion.match(/^你的([^，,]+?)(?:被打断|被(?:[^，,]+)打断)$/);
    if (englishKick || chineseKick) {
      const matching = candidates.filter((event) =>
        event.kind === "kick-eaten" &&
        event.time === time &&
        (!englishKick || event.fields.source?.toLowerCase() === englishKick[1]!.toLowerCase()),
      );
      const kickField = (key: "interrupted" | "kick") => matching.flatMap((event) => {
        const spell = event.fields[key];
        return spell ? [{ value: spellKey(spell), source: "kick-eaten menu event" }] : [];
      });
      // A leftover article or qualifier is not evidence of a different spell.
      const known = (text: string) => {
        const name = text.replace(/^(?:a|an|the|their|his|her) /i, "").replace(/ cast$/i, "");
        const key = spellKey(name);
        if (englishNameIndex()?.has(name) || candidates.some(({ fields }) =>
          [fields.interrupted, fields.kick].some((value) => value && spellKey(value) === key),
        )) return key;
        return undefined;
      };
      const cast = known(englishKick?.[2] ?? chineseKick![1]!);
      if (cast) compare("answerInterruptedSkill", claim, cast, kickField("interrupted"));
      const kick = englishKick && known(englishKick[3]!);
      if (kick) compare("answerInterruptSkill", claim, kick, kickField("kick"));
      continue;
    }

    const lockDeath = assertion.match(
      /^(?:你被打断后死在这次锁定内|你在这次锁定期间死亡|you died (?:during|inside) (?:the|that) lockout)$/i,
    );
    if (lockDeath) {
      const evidence = candidates.flatMap((event) => {
        const { lockout, ourDeathT, ourDeathUnit } = event.fields;
        if (event.kind !== "kick-eaten" || event.time !== time ||
          !lockout || !ourDeathT || !ourDeathUnit ||
          !event.fields.source || !event.fields.interrupted) return [];
        // A kick-eaten candidate may name a teammate's death. Only compare a
        // first-person claim if the candidate's first unit names the deceased.
        if (event.units.split("/")[0] !== ourDeathUnit) return [];
        const margin = Number(ourDeathT) - event.time - Number(lockout);
        if (!Number.isFinite(margin) || Math.abs(margin) <= 0.2) return [];
        return [{ value: margin < 0, source: "kick-eaten death and lockout endpoints" }];
      });
      compare("answerDeathInsideLockout", claim, true, evidence);
      continue;
    }

    const chainEnd = assertion.match(new RegExp(
      `^下一段连续控制链结束于(${CLOCK})$`,
    ));
    if (chainEnd) {
      const evidence = candidates.flatMap((event) => {
        if (event.kind !== "missed-sync-window") return [];
        const span = event.fields.enteredNextLock?.match(/\bin the (\d+)–(\d+) lock \(/);
        return span && Number(span[1]) === time
          ? [{ value: Number(span[2]), source: "missed-sync-window next lock" }]
          : [];
      });
      compare("answerContinuousControlEnd", claim, readTime(chainEnd[1]!), evidence);
      continue;
    }

    const activity = assertion.match(new RegExp(
      `^(${UNIT})在这段防御期间(?:的)?攻击活动(?:为|是)(\\d+)\\s*[/／]\\s*(\\d+)秒$`,
    ));
    if (activity) {
      const evidence = rows.flatMap((row) => {
        if (row.tag !== "ENEMY DEF" || row.time !== time) return [];
        return (row.body.split(" | during it: ")[1] ?? "").split("; ").flatMap((segment) => {
          const bin = segment.match(/^(\d+)\([^()]+\).*? · attack activity in (\d+) of (\d+) s/);
          return bin && bin[1] === unitId(activity[1]!)
            ? [rowEvidence(row, `${bin[2]}/${bin[3]}`)]
            : [];
        });
      });
      compare("answerAttackActivity", claim, `${activity[2]}/${activity[3]}`, evidence);
      continue;
    }

    const immune = assertion.match(new RegExp(
      `^(${UNIT})(没有|因递减)?免疫(?:了)?[「“]?([^「」“”，,]+?)[」”]?$`,
    ));
    if (immune) {
      const evidence = sameTimedActor(rows, immune[1]!, time, "CC ON ENEMY")
        .filter(hasLandedControlSpan)
        .filter((row) => spellKey(row.body.split(" ← ")[1]?.split(" (by ")[0] ?? "") === spellKey(immune[3]!))
        .map((row) => rowEvidence(row, false));
      const contested = sameTimedActor(rows, immune[1]!, time, "CC NOT LANDED").some((row) =>
        /\bIMMUNE\b/.test(row.body) &&
        spellKey(row.body.split(" ← ")[1]?.split(" (")[0] ?? "") === spellKey(immune[3]!),
      );
      compare("answerLandedControlImmune", claim, immune[2] !== "没有", contested ? [] : evidence);
      continue;
    }

    const duration = assertion.match(new RegExp(
      `^(${UNIT})(?:的|施放的)(.+?)(?:实测|实际|观察到)(?:持续|生效)(?:了)?(\\d+(?:\\.\\d+)?)\\s*${SECONDS}$`,
    ));
    if (duration) {
      const evidence = sameTimedActor(rows, duration[1]!, time, "PRESS").flatMap((row) => {
        const span = row.body.match(/\): (.+?) \(lasts (\d+(?:\.\d+)?)s observed(?:[, )])/);
        return span && spellKey(span[1]!) === spellKey(duration[2]!)
          ? [rowEvidence(row, Number(span[2]))]
          : [];
      });
      compare("answerObservedPressDuration", claim, Number(duration[3]), evidence);
      continue;
    }

    const backlash = assertion.match(new RegExp(
      `^(${UNIT})(的(?:宠物|守护者))?(?:用|以)(.+?)驱散(?:了)?(.+?)[，,](?:但)?(?:该)?(?:宠物|守护者|驱散者)?(未命中反噬|未受到反噬|没有受到反噬|受到反噬)$`,
    ));
    if (backlash) {
      const evidence = sameTimedActor(rows, backlash[1]!, time, "MINOR DISPELS").flatMap((row) => {
        const cast = row.body.match(/^\d+\([^()]+\)('s (?:guardian|pet))?: (.+?) ×\d+ \(/);
        if (!cast || !!cast[1] !== !!backlash[2] || spellKey(cast[2]!) !== spellKey(backlash[3]!)) return [];
        return [...row.body.matchAll(/(\d+:\d{2}) ([^;]+?) — (no backlash horror landed|backlash horror landed)/g)]
          .filter((entry) => readTime(entry[1]!) === time &&
            entry[2]!.split("、").some((spell) => spellKey(spell) === spellKey(backlash[4]!)))
          .map((entry) => rowEvidence(row, entry[3] === "backlash horror landed"));
      });
      compare("answerDispelBacklash", claim, backlash[5] === "受到反噬", evidence);
      continue;
    }

    const dispels = assertion.match(new RegExp(
      `^(${UNIT})(的(?:宠物|守护者))?在本回合的折叠驱散记录中(?:用|以)(.+?)驱散(?:了)?(\\d+)次$`,
    ));
    if (dispels) {
      const evidence = sameTimedActor(rows, dispels[1]!, time, "MINOR DISPELS").flatMap((row) => {
        const cast = row.body.match(/^\d+\([^()]+\)('s (?:guardian|pet))?: (.+?) ×(\d+) \(/);
        return cast && !!cast[1] === !!dispels[2] && spellKey(cast[2]!) === spellKey(dispels[3]!)
          ? [rowEvidence(row, Number(cast[3]))]
          : [];
      });
      compare("answerFoldedDispelCount", claim, Number(dispels[4]), evidence);
    }
  }
  return { issues, checked };
}
