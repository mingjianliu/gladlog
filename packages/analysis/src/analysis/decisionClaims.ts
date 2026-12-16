import { SPELL_NAME_ZH_TO_EN } from "../data/spellNameZhLintTable";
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
    if (NON_ASSERTION.test(statement)) continue;
    const conflict =
      openerConflict(statement, cited) ?? releaseConflict(statement, cited);
    if (conflict) return conflict;
  }
  return undefined;
}
