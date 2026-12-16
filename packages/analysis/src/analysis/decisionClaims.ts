import { SPELL_NAME_ZH_TO_EN } from "../data/spellNameZhLintTable";
import { isClassLabel } from "./rosterLint";
import type { CandidateEvent } from "./types";

const CONTROL_OPENER =
  /^Control opener: (.+?) \(teammate\)\. Your contribution: (.+?) \(overlap\)\.$/i;

const TRINKET_RELEASE =
  /(?:^|[;|]\s*)release: ([^;|]+?) at (\d+\.\d{3})s by PvP trinket \(cut short; had not expired\)/gi;

// No attempt to interpret quoted or conditional claims. Declarations in a
// question, negation, suggestion or comparison with another round do not
// assert that this happened in the cited event.
const NON_ASSERTION =
  /[?？"“”「」]|\b(?:if|would|could|may|might|maybe|perhaps|possibly|whether|unclear|not|never|false|incorrect|wrong|didn[’']t|don[’']t|should|next time|another round|earlier round|later round)\b|(?:^|\s)'(?=\w)|如果|假如|若|可能|也许|或许|说不准|不确定|无法确认|是否|说法有误|说法不对|误以为|没有|并非|不是|并未|未能|可别|别把|不要|不代表|下次|上一轮|另一轮|其他回合/i;

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function spellPattern(english: string): string {
  const names = [english];
  for (const [chinese, name] of Object.entries(SPELL_NAME_ZH_TO_EN)) {
    if (name.toLowerCase() === english.toLowerCase()) names.push(chinese);
  }
  // Official zh-CN localization for Song of Chi-Ji, which the generic
  // prompt lint table does not cover.
  if (english.toLowerCase() === "song of chi-ji") names.push("赤精之歌");
  if (english.toLowerCase() === "pain suppression") names.push("痛苦压制");
  return `(?:${names.map(escapePattern).join("|")})`;
}

function oneCited(cited: readonly CandidateEvent[], type: string) {
  const candidates = cited.filter((event) => event.type === type);
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** Bound an explicit leading replay timestamp to the cited application. */
function matchesTime(text: string, seconds: number): boolean {
  const match = text.match(/^\s*(?:at\s+|from\s+|在\s*|从\s*)(?:(\d+):(\d{2})|(\d+(?:\.\d+)?)\s*(?:s\b|秒))/i);
  if (!match) return true;
  const claimed = match[3] === undefined
    ? Number(match[1]) * 60 + Number(match[2])
    : Number(match[3]);
  return Number.isInteger(claimed)
    ? Math.floor(seconds) === claimed
    : Math.abs(seconds - claimed) < 0.0005;
}

function openerConflict(text: string, cited: readonly CandidateEvent[]) {
  const candidate = oneCited(cited, "missed-sync-window");
  if (!candidate || !matchesTime(text, candidate.t)) return undefined;
  const notes = (candidate.decisionNotes ?? [])
    .filter((note) => /^Control opener:/i.test(note));
  if (notes.length !== 1) return undefined;
  const opener = notes[0]?.match(CONTROL_OPENER);
  if (!opener || opener[1]!.toLowerCase() === opener[2]!.toLowerCase()) {
    return undefined;
  }

  const spell = spellPattern(opener[2]!);
  const misleadingOpener = new RegExp(
    String.raw`(?:\byour\s+${spell}\s+(?:set (?:that|this|the) (?:lock|control chain) up|(?:started|opened|began|initiated) (?:that|this|the) (?:lock|control chain|cc chain))\b|(?:你的\s*${spell}\s*(?:先手)?(?:开启|打开|起手建立)了?(?:这|该|这次|这一)\s*(?:段)?(?:控制链|控制窗口)|你(?:先手)?用\s*${spell}\s*(?:先手)?(?:开启|打开|起手建立)了?(?:这|该|这次|这一)\s*(?:段)?(?:控制链|控制窗口)))`,
    "i",
  );
  if (misleadingOpener.test(text)) {
    return `The cited control opened with the teammate's ${opener[1]}; your ${opener[2]} overlapped it.`;
  }
  return undefined;
}

function releaseConflict(text: string, cited: readonly CandidateEvent[]) {
  const candidate = oneCited(cited, "death-setup");
  if (!candidate) return undefined;
  const releases = (candidate.decisionNotes ?? []).flatMap((note) =>
    [...note.matchAll(TRINKET_RELEASE)].map((match) => ({
      spell: match[1]!.trim(),
      seconds: Number(match[2]),
    })),
  );
  for (const { spell, seconds } of releases) {
    if (!matchesTime(text, seconds)) continue;
    const sameSpell = (name: string) => name.toLowerCase() === spell.toLowerCase();
    const applications = (candidate.facts.chain ?? "")
      .split("; ")
      .filter((link) => sameSpell(link.replace(/ \d+(?:\.\d+)?[-–]\d+(?:\.\d+)?$/, "")));
    if (applications.length > 1 || releases.filter((release) => sameSpell(release.spell)).length > 1) continue;

    const name = spellPattern(spell);
    const natural = String.raw`(?:expired (?:naturally|on its own)|naturally expired|ended (?:naturally|on its own)|naturally ended|ran (?:out|its full duration))`;
    if (new RegExp(
      String.raw`(?:${name}\s+(?:had\s+)?(?:already\s+)?${natural}\b|${name}\s*(?:已经|已)?(?:自然结束|自然消失|自然到期|自己结束|自行结束))`,
      "i",
    ).test(text)) {
      return `The cited ${spell} was cut short by the PvP trinket before expiry.`;
    }

    // An observed removal and a plausible nominal limit do not establish
    // how many seconds were left on this specific application.
    const imminent = String.raw`(?:was (?:already )?about to (?:end|expire)|was (?:already )?going to (?:end|expire))`;
    if (new RegExp(
      String.raw`(?:${name}(?:,\s*which)?\s+${imminent}\b|${name}(?:\s*[,，]\s*(?:它)?\s*)?\s*(?:本来|原本|已经|都)?(?:就)?(?:快要|快|马上就要|马上|即将)(?:自然)?(?:结束|消失|到期)了?)`,
      "i",
    ).test(text)) {
      return `The cited trinket cut ${spell} short; the time remaining before natural expiry is unverified.`;
    }
  }
  return undefined;
}

// A later successful heal identifies its recipient, never the target of
// an earlier refusal. Limit the check to an assertion about that refusal.
function refusalConflict(text: string, event: CandidateEvent) {
  if (event.type !== "cd-hoarded" || !matchesTime(text, event.t)) return;
  if (/\b(?:unknown|unsure|uncertain|possibly|seems?|apparently|probably)\b|不明|未知|未必|猜测|不一定/i.test(text)) return;
  for (const note of event.decisionNotes ?? []) {
    if (!note.startsWith("Observed responses — ")) continue;
    const refusals = note.matchAll(/(?:— |; )([^;]+?) rejected at [\d.]+s \(target not in line of sight; target unknown\)/g);
    for (const [, name] of refusals) {
      // Later attempts are outside the cited crisis window.
      if (!name || name.startsWith("later ")) continue;
      const spell = spellPattern(name);
      const who = String.raw`([\p{L}'’-]+(?: (?:Knight|Hunter))?)`;
      const claim = new RegExp(
        String.raw`(?:\b${spell}\b(?: and [\p{L}'’ -]{1,35}?)?(?: presses| casts)? (?:was |were )?(?:failed|refused|rejected|blocked) (?:because|as) (?:the |your )?${who} was out of (?:line of sight|los)\b|\b${spell} (?:on|for) (?:the |your )?${who} (?:was )?(?:failed|refused|rejected|blocked)\b|(?:给|对)${who}(?:施放的|使用的|的)${spell}(?:因卡视野|因视野)?(?:失败|被拒绝))`,
        "iu",
      ).exec(text);
      const target = claim?.slice(1).find(Boolean);
      // "The target was out of sight" correctly reports the refusal.
      // Only a class or an explicit player name adds an attribution.
      if (!target || /^(?:target|ally|teammate|you|目标|队友|你)$/i.test(target)) continue;
      const victim = event.facts.crisisUnit;
      if (isClassLabel(target) || target === victim || target === victim?.split("-")[0]) {
        return `The refused ${name} has no verified target.`;
      }
    }
  }
}

// A successful allied defensive disproves round-wide non-use, but says
// nothing about availability at another instant or for a different ally.
function nonUseConflict(text: string, event: CandidateEvent) {
  if (event.type !== "death-setup") return;
  const statement = text.trim();
  if (!/never|unused|没用|没交|未施放/i.test(statement)) return;
  for (const note of event.decisionNotes ?? []) {
    for (const [, name] of note.matchAll(/; logged press: ([^;]+?) on [^;]+? at [\d.]+s \(\d+ ms before death\)/g)) {
      if (!name) continue;
      const spell = spellPattern(name);
      const claim = new RegExp(
        String.raw`^(?:(?:this (?:round|match|game),? )?(?:you never (?:cast|used|pressed) ${spell}|${spell} (?:went unused|was never (?:cast|used|pressed)))(?: (?:this|all) (?:round|match|game))?|(?:这局|这场|整局|全场)你?(?:从来)?(?:没用|没交|未施放)(?:过)?${spell})[。.]?$`,
        "i",
      );
      if (claim.test(statement)) return `A successful ${name} was recorded before death.`;
    }
  }
}

/**
 * Check explicit control attribution or expiry claims against the cited
 * candidate evidence. Unsupported phrasing and competing citations abstain.
 */
export function decisionConflict(
  text: string,
  cited: readonly CandidateEvent[],
): string | undefined {
  // Keep question marks in each segment so an apparent claim in a question
  // stays distinguishable. A decimal point does not end a sentence.
  for (const statement of text.split(/(?<=[。！？!?])|\r?\n|\.(?=\s|$)/)) {
    if (cited.length === 1) {
      const denied = nonUseConflict(statement, cited[0]!);
      if (denied) return denied;
    }
    if (NON_ASSERTION.test(statement)) continue;
    if (cited.length === 1) {
      const attributed = refusalConflict(statement, cited[0]!);
      if (attributed) return attributed;
    }
    const conflict =
      openerConflict(statement, cited) ?? releaseConflict(statement, cited);
    if (conflict) return conflict;
  }
  return undefined;
}
