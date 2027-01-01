/**
 * Everything a reader is told about one round, statement by statement: the
 * whole prompt, line by line, and every page (`productSurface.ts`). What a
 * statement is, is written here and nowhere else:
 *  - a line of text says the parts of it set off by ` | `, `; `, ` · ` or brackets,
 *    each of them about the line's head;
 *  - a list (`Label: a, b` and the lists of `[RES]`, of a fact, of a note)
 *    says each entry on its own;
 *  - a row of a page says each of its fields, about what the row is of.
 *
 * How a line is cut is where this ruler could be made loose, so the uncut line
 * is kept beside its statements (`whole`, `cutFrom`): a statement that is
 * reported comes out of a line that is (`uncutAgrees` in `threeWorlds.ts`).
 *
 * What is not a statement about the round is taken off by name (`Norm`): an
 * id, a number in a sequence, the count of a list held to its length, the first of a list
 * printed as its head, what the prompt says of how to read its menu, which
 * is held to what is written for that menu, and the end of a window as a part
 * of which window it is. Each can be left on, to see what it lets through.
 */
import { buildFindingsPrompt, type CandidateEvent } from "@gladlog/analysis";
import { PEEL_SECTION_HEADER } from "@gladlog/analysis/src/context/peelOptions";
import { parseResRow, splitResList } from "@gladlog/analysis/src/context/resRow";
import { RES_ABSENT_LEGEND } from "@gladlog/analysis/src/context/timelineSections/formatTimeline";
import { POSITIONING_BURST_ANSWERED_XREF } from "@gladlog/analysis/src/utils/positionAnalysis";

import type { Surface } from "./productSurface";

export type Norm = "id" | "sequence" | "legend" | "menu-count" | "list-count" | "head-of-list" | "list-in-sentence" | "row-identity";

export interface Reading {
  /** entry, what it is about and what it says → how often it is said */
  said: Map<string, number>;
  /** how often each norm took something off */
  used: Map<Norm, number>;
  /** the same uncut: a whole line, a whole field as it is printed → how often */
  whole: Map<string, number>;
  /** a statement → the uncut ones it was cut out of */
  cutFrom: Map<string, Set<string>>;
  /** entry and [RES] row of every row printed in full: it says what is there,
   * not what left (`left`) */
  inFull: Set<string>;
  /** entry, what it is about and the entry a bracket stands behind → what the
   * brackets behind it say */
  behind: Map<string, Set<string>>;
}

const SEP = "\u0001";
export const statement = (key: string) => {
  const [entry, about, says] = key.split(SEP) as [string, string, string];
  return { entry, about, says };
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The entries that are not read: the ruler's own, and one that is read before
 * the other cards of a page hide a part of it (`uncovered.all`). */
const NOT_READ = /^(menu\.|uncovered\.(en|zh)$)/;
/** What the stack writes on a card or a row for the unknown policy: no page and no
 * prompt prints it. */
const INTERNAL = new Set(["accused", "handClaims", "unverified", "defensivesUntold"]);

/** The surface without it. */
export const withoutInternal = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(withoutInternal)
    : isObj(v)
      ? Object.fromEntries(
          Object.entries(v).flatMap(([k, x]) =>
            INTERNAL.has(k) ? [] : [[k, withoutInternal(x)]],
          ),
        )
      : v;

/** How a fact, or a name list in a sentence, sets its entries apart. */
const ENTRIES = /; |、| \/ | \+ |, /;
/** What a row is of, where it is there. */
const OF = [
  "type", "kind", "t", "tS", "deathS", "fromS", "fromSeconds", "atSeconds",
  "anchorFrom", "unitName", "unitNames", "name", "playerName", "targetName",
  "casterName", "unitId", "targetId", "spellId", "spellName", "spell", "role",
];
/** …and, by a norm of its own: a window is of its end too — what is said of a
 * longer one is said of another, and one whose end is not told goes whole. */
const ALSO_OF = ["toS", "toSeconds", "windowFromSeconds", "windowToSeconds"];
const isCard = (o: Obj) => "type" in o && ("facts" in o || "text" in o || "unitNames" in o);

/** Between a bracket and the entry it stands behind. */
const OF_ENTRY = "\u0002";
/** What a bracket stands behind: the entry it qualifies, not the line. */
const ofEntry = (before: string): string =>
  before
    .split(/; |, |、| \| | · | — |: |[([]/)
    .at(-1)!
    .replace(/\s+/g, " ")
    .trim();

/** A line's parts: the brackets out of it, both cut at `; `, the line at ` | ` too
 * (a line of the prompt at ` — ` as well). The full stop is of the line, not of its last part. */
function partsOf(line: string, at = / \| |; |;(?=LoS)| ?· /): string[] {
  const inside: Array<[says: string, of: string]> = [];
  // a press's bracket is a list of its own: how long, how many, when back
  const press = /\[PRESS\]/.test(line);
  // (how long a dispeller was locked out is said beside that they were)
  let rest = line.replace(/(locked out|被控\/被锁)(?: for)? (\d[\d.]* ?(?:s|秒))(?: of it)?/g, "$1 (locked $2)");
  for (;;) {
    const open = /\(([^()]*)\)/.exec(rest);
    if (!open) break;
    inside.push([open[1]!, ofEntry(rest.slice(0, open.index))]);
    rest = rest.slice(0, open.index) + rest.slice(open.index + open[0].length);
  }
  const cut = (s: string, at: RegExp) =>
    s
      .split(at)
      .map((p) => p.replace(/\s+/g, " ").trim().replace(/(?<!\.)\.$/, ""))
      .filter(Boolean);
  // what is said of the last entry of a list in square brackets is no part of its name
  rest = rest.replace(/ \[([a-z][^\][]* [^\][]*)\]/g, (_, p: string, at: number) => {
    inside.push([p, ofEntry(rest.slice(0, at))]);
    return "";
  });
  // (a tag at the line's end is of the line, not of its last part)
  const tags: string[] = [];
  rest = rest.replace(/ (\[[A-Z][A-Z ]+\])\s*$/, (_, tag: string) => {
    tags.push(tag);
    return "";
  });
  return [
    ...cut(rest, at),
    ...tags,
    ...inside.flatMap(([p, of]) =>
      // (a bracket with a list of its own is of the line)
      cut(p, press ? /; |, / : /; /).map((x) => `(${x})${of && !x.includes(": ") ? OF_ENTRY + of : ""}`),
    ),
  ];
}
/** `Label: a, b, c` → each entry under the label (one that ends in a time of
 * its own, `ready at 0:57: a、b`, included). */
function entriesOf(part: string): string[] {
  const m = /^(\(?(?:[^:]{1,60}| ?[^:]{1,50}\d:\d\d)): (.+?)(\)?)$/.exec(part);
  const list = m?.[2]!.split(/、|, /);
  return m && list && list.length > 0 && !/^\d/.test(m[2]!)
    ? list.map((x) => `${m[1]}: ${x.trim()}`)
    : [part];
}

export function readingOf(
  surface: Surface,
  leaveOn: ReadonlySet<Norm> = new Set(),
): Reading {
  const said: Reading["said"] = new Map();
  const used: Reading["used"] = new Map();
  const whole: Reading["whole"] = new Map();
  const cutFrom: Reading["cutFrom"] = new Map();
  const inFull: Reading["inFull"] = new Set();
  const behind: Reading["behind"] = new Map();
  const norm = (n: Norm): boolean => {
    if (leaveOn.has(n)) return false;
    used.set(n, (used.get(n) ?? 0) + 1);
    return true;
  };
  let entry = "";
  /** the line or field that is being cut */
  let uncut = "";
  const read = (about: string, printed: string) => {
    uncut = [entry, about, printed].join(SEP);
    whole.set(uncut, (whole.get(uncut) ?? 0) + 1);
  };
  const say = (about: string, printed: string) => {
    const [says, entryOf] = printed.split(OF_ENTRY) as [string, string?];
    if (entryOf !== undefined) {
      const at = [entry, about, entryOf].join(SEP);
      behind.set(at, (behind.get(at) ?? new Set()).add(says));
    }
    const key = [entry, about, says].join(SEP);
    said.set(key, (said.get(key) ?? 0) + 1);
    const of = cutFrom.get(key) ?? new Set();
    cutFrom.set(key, of.add(uncut));
  };
  const text = (about: string, line: string, at?: RegExp) => {
    const [head, ...parts] = partsOf(line, at);
    if (head === undefined) return;
    // a head that is itself a list has nothing more to be about
    const heads = entriesOf(head);
    for (const h of heads) say(about, h);
    const of = heads.length > 1 ? heads[0]!.split(": ")[0]! : head;
    for (const p of parts) for (const e of entriesOf(p)) say(`${about} › ${of}`, e);
  };

  /** the cards of a prompt, by id: what its notes are about */
  let cards = new Map<string, string>();
  const fact = (about: string, k: string, v: string) => {
    // the other locks a card's buttons were held through (`held`)
    if (k === "alsoHeldAt") return;
    for (const e of v.split(ENTRIES)) say(about, `${k} ∋ ${e}`);
  };
  /** one card can list several locks its buttons were held through: each says
   * the same as a card of its own */
  const held = (facts: Obj) => {
    if (facts["healer"] === undefined || facts["readyCds"] === undefined) return;
    const m = (t: string) =>
      /^\d+$/.test(t) ? `${Math.floor(Number(t) / 60)}:${String(Number(t) % 60).padStart(2, "0")}` : t;
    for (const t of [String(facts["t"]), ...String(facts["alsoHeldAt"] ?? "").split(/[^0-9:]+/)])
      if (t)
        for (const b of String(facts["readyCds"]).split(ENTRIES))
          say(`the lock on ${String(facts["healer"])} at ${m(t)}`, `held ${b}`);
  };
  const note = (about: string, n: string) => {
    const [, label, said] = /^([^—]{1,60}) — (.*)$/s.exec(n) ?? ["", "", n];
    if (label) text(`${about} › ${label}`, label);
    const sentences = said!.split(/(?<=[.。]) /);
    // (a bracket in it is of its own piece, not of the note)
    for (const s of sentences.flatMap((x) => x.split(/; (?![^()]*\))/)))
      text(`${about} › ${label || sentences[0]!.slice(0, 60)}`, s);
  };
  const prompt = (whole: string, input: Obj | undefined) => {
    cards = new Map();
    // everything under the menu but the notes says how to read a menu like it
    const legend =
      !!input &&
      whole ===
        buildFindingsPrompt(
          input["candidates"] as CandidateEvent[],
          String(input["richContext"] ?? ""),
          String(input["spec"] ?? ""),
        );
    let under = false;
    let section = "";
    let anchor = "";
    const lines = whole.split("\n");
    const menu = lines.filter((l) => /^ {2}- id=/.test(l)).length;
    for (const [i, printed] of lines.entries()) {
      // (a header's word on another line of the prompt goes with that line)
      const line =
        printed.includes(POSITIONING_BURST_ANSWERED_XREF) && norm("legend")
          ? printed.replace(POSITIONING_BURST_ANSWERED_XREF, "")
          : printed;
      // a section is over at an empty line or a tag: what is under it is
      // about it, what comes after is not
      if (!line.trim() || line.startsWith("<")) section = "";
      if (!line.trim()) continue;
      const named = /^[A-Z][A-Z'&/ ]{5,}/.test(line) ? /^[A-Z][A-Z'&/ ]+/.exec(line)![0].trim() : undefined;
      const time = /^(\d+:\d\d)(?:–\d+:\d\d)?\s/.exec(line);
      section = time ? "" : (named ?? section);
      if (time) anchor = line.slice(0, 60);
      read(/^ {6}\[RES\]/.test(line) ? `[RES] ${anchor}` : section, line);
      if (i === 0) {
        // how many findings to write: of the menu's length, which is held to
        // the length it has
        const n = /Produce (?:up to (\d+)|(\d+)-\d+)/.exec(line);
        const fits = n?.[1] ? Number(n[1]) <= menu : menu === 0 || menu >= Number(n?.[2]);
        if (n && fits && norm("menu-count")) {
          say("", line.slice(0, n.index));
          continue;
        }
      }
      // …and so is the word for a menu of none
      if (line === "  (none)" && lines[i - 1]?.startsWith("Event menu") && norm("menu-count")) continue;
      const row = parseResRow(line);
      if (row) {
        const at = `[RES] ${anchor}`;
        {
          // a change against the row before: what came back is ready
          const ready = row.delta
            ? row.rdy.split(/ (?=[+~-])/).flatMap((x) => (/^[+~]/.test(x) ? [x.slice(1)] : []))
            : splitResList(row.rdy);
          for (const x of ready) if (x !== "—") say(at, `ready ${x}`);
          // …and what left the list was pressed
          if (row.delta)
            for (const x of row.rdy.split(/ (?=[+~-])/))
              if (x.startsWith("-")) say(at, `left ${x.slice(1)}`);
          if (!row.delta) inFull.add([entry, at].join(SEP));
          for (const x of splitResList(row.cd)) if (x !== "—") say(at, `on cooldown ${x}`);
        }
        for (const [k, v] of Object.entries(row))
          if (!["rdy", "cd", "delta"].includes(k) && v !== undefined) {
            const [label, list] = /^(.*?blocks self-cast of )(.*)( \(.*)$/.exec(String(v))
              ?.slice(1, 3) ?? ["", String(v)];
            for (const x of splitResList(list!).flatMap((y) => y.split(label ? ", " : "\u0000")))
              say(at, `${k} ${label}${x}`);
          }
        continue;
      }
      const card = /^ {2}- id=(.*?) type=(\S+) (.*?)units=(.*?) facts=\{(.*)\}(.*)$/.exec(line);
      if (card) {
        const [, id, type, when, units, facts, after] = card as unknown as string[];
        const about = `card ${type} ${when}${units}`;
        cards.set(id!, about);
        say(norm("id") ? about : `${about} ${id}`, "is in the menu");
        const all = Object.fromEntries(
          facts!.split(/, (?=[A-Za-z0-9_]+=)/).map((f) => {
            const eq = f.indexOf("=");
            return [f.slice(0, eq), f.slice(eq + 1).replaceAll(",\u00a0", ", ")];
          }),
        );
        for (const [k, v] of Object.entries(all)) fact(about, k, v);
        held(all);
        if (after!.trim()) say(about, after!.trim());
        continue;
      }
      if (line.startsWith("Decision evidence [")) {
        const [id, ...notes] = JSON.parse(line.slice("Decision evidence ".length)) as string[];
        for (const n of notes) note(`note on ${cards.get(id!) ?? id}`, n);
        continue;
      }
      under ||= line === "Event legend:";
      // how to read a section, over it while it has a line: over none it is
      // read as any other
      const over = lines[i + 1]?.trim() ? !/^(<|[A-Z][A-Z'&/ ]{5,})/.test(lines[i + 1]!) : false;
      // (…and a card's fact, while a card has it)
      if (((line === PEEL_SECTION_HEADER && over) || line.startsWith("- For external-unused, facts.freeGapS is")) && norm("legend"))
        continue;
      // how to read a row with a button left off it, in the other's place
      if (line === RES_ABSENT_LEGEND.untold && norm("legend")) {
        text(section, RES_ABSENT_LEGEND.told);
        continue;
      }
      if (under && legend && norm("legend")) continue;
      // the kit's line is a list of enemies, each with a list of controls
      const kit = /^(ENEMY CC KIT \(.*?\)): (.+)$/.exec(line);
      if (kit) {
        say(section, kit[1]!);
        for (const e of kit[2]!.split("; ")) {
          const at = e.indexOf("): ") + 1;
          for (const c of e.slice(at + 2).split(/, (?=[A-Z])/))
            say(`${kit[1]!} › ${e.slice(0, at)}`, c);
        }
        continue;
      }
      // how to read a mark is there while the mark is
      if (/^\s*`/.test(line) && norm("legend")) continue;
      // a window is of its span and its target; what is said of it comes after,
      // and whether it was punished is said on its own
      const span = line
        .replace(
          /^(\s*\[(?:KILL WINDOW|VULNERABLE)\] \d+:\d\d–\d+:\d\d(?: \(\d+s\))? on [^:]*): /,
          "$1; ",
        )
        .replace("no major defensives, ", "no major defensives; ")
        // (each enemy's controls under its own name, whoever is named first)
        .replace(/\| IN LoS: ([^|]*)/, (_, all: string) => `| ${all.trim().split("; ").map((e) => `IN LoS, ${e}`).join("; ")} `)
        // (whom a spot is good against is said of the one it names)
        .replace(/(\(pillar-blocks [^()]*(?:\([^()]*\))?)\) — that enemy only/, "$1, that enemy only)");
      text(section, span, / \| |; | · | — /);
    }
  };

  /** the names a row lists, each with whose it is */
  const listed = (o: Obj): string[] => {
    const facts = (o["facts"] ?? (o["text"] as Obj | undefined)?.["facts"]) as Obj | undefined;
    return Object.values(facts ?? {})
      .flatMap((v) => (typeof v === "string" ? v.split(ENTRIES) : []))
      .map((x) => x.replace(/ \(.*$/, ""))
      .filter((x) => /[A-Za-z]{3}/.test(x));
  };
  /** a sentence with the row's own names in a row read as one list */
  const sentence = (s: string, names: readonly string[]): string => {
    if (!names.length) return s;
    const any = [...new Set(names)]
      .sort((a, b) => b.length - a.length)
      .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("|");
    const one = `(?:${any})(?: ?\\([^()]*\\))?`;
    const run = new RegExp(`${one}(?:(?:; |、|, | / | \\+ | and )${one})*`, "g");
    const out = s.replace(run, "{list}");
    return out !== s && norm("list-in-sentence") ? out : s;
  };
  const walk = (value: unknown, about: string, path: string, names: readonly string[]): void => {
    if (value === null || value === undefined) return;
    if (typeof value !== "object") read(about, `${path}: ${String(value)}`);
    if (typeof value === "string") {
      // a card's sentence says one thing between two commas
      const clauses =
        path === "detail" ? sentence(value, names).split(/[,，。;；]\s*(?!\d)|\. (?=[A-Z{])/).filter(Boolean) : undefined;
      for (const p of clauses?.flatMap((c) => partsOf(c)) ?? partsOf(sentence(value, names))) for (const e of entriesOf(p)) say(about, `${path}: ${e}`);
      return;
    }
    if (typeof value !== "object") return say(about, `${path}: ${String(value)}`);
    if (Array.isArray(value)) {
      // the pieces a label is put together of, which is read itself
      if (path.endsWith("parts") && value.some((v) => typeof v === "string")) return;
      const rows = value.filter(isObj);
      const named = rows.map((o) => headOf(o));
      for (const v of value) {
        if (isObj(v)) row(v, about, path);
        else walk(v, about, path, names);
      }
      // two rows of one name: which of their fields go together is said too,
      // or one could take the other's
      for (const [i, o] of rows.entries()) {
        if (named.filter((n) => n === named[i]).length < 2) continue;
        // (a part of the row that is an object of its own — its target — too)
        const fieldsOf = (x: Obj, under = ""): Array<[string, unknown]> =>
          Object.entries(x).flatMap(([k, v]) =>
            INTERNAL.has(k) || v === undefined || v === null || k === "id" || k === "key"
              ? []
              : isObj(v)
                ? fieldsOf(v, `${under}${k}.`)
                : typeof v === "object"
                  ? []
                  : [[under + k, v] as [string, unknown]],
          );
        const plain = fieldsOf(o);
        const of = `${about} › ${path}[${named[i]}]`;
        for (const [j, [a, x]] of plain.entries())
          for (const [b, y] of plain.slice(j + 1))
            say(of, `${a}: ${String(x)} beside ${b}: ${String(y)}`);
      }
      return;
    }
    for (const [k, v] of Object.entries(value as Obj)) {
      if (INTERNAL.has(k)) continue;
      walk(v, about, path ? `${path}.${k}` : k, names);
    }
  };
  /** what a row is known by */
  const headOf = (o: Obj): string => {
    const card = isCard(o);
    const nested = Object.values(o).find(isObj);
    // a fact that is one word: without it there is no such row
    if (o["kind"] === "trinketState")
      return `kind="trinketState" state=${JSON.stringify(o["state"])}`;
    const keys = ALSO_OF.some((k) => o[k] !== undefined) && norm("row-identity") ? [...OF, ...ALSO_OF] : OF;
    const head = [o, ...(nested ? [nested] : [])]
      .map((x) =>
        keys.flatMap((k) =>
          x[k] === undefined || isObj(x[k]) || (card && /^spell/.test(k)) ? [] : [`${k}=${JSON.stringify(x[k])}`],
        ).join(" "),
      )
      .find(Boolean);
    return head ?? "";
  };
  const row = (o: Obj, about: string, path: string) => {
    const card = isCard(o);
    const head = headOf(o);
    const of = `${about} › ${path}[${head}]`;
    read(about, `${path}[${head}]`);
    say(of, "is there");
    const names = listed(o);
    for (const [k, v] of Object.entries(o)) {
      if (INTERNAL.has(k) || v === undefined) continue;
      if (k === "id" && card && norm("id")) continue;
      if (k === "itemCount" && typeof o["summary"] === "string") {
        // the length of a list whose entries are counted by kind beside it
        const sum = [...o["summary"].matchAll(/(\d+)(?:×| 次)/g)].reduce((s, m) => s + Number(m[1]), 0);
        if (sum === v && norm("list-count")) continue;
      }
      if (k === "key" && /^p\d+$/.test(String(v)) && norm("sequence")) continue;
      if ((k === "spell" || k === "spellId") && card && "facts" in o) {
        // the head of a card is the first of the buttons it lists
        if (k === "spellId" || names.includes(String(v))) {
          if (norm("head-of-list")) continue;
        }
      }
      if (k === "facts" && isObj(v)) {
        read(of, JSON.stringify(v));
        for (const [f, x] of Object.entries(v)) fact(of, f, String(x));
        held(v);
      }
      else if (k === "decisionNotes" && Array.isArray(v)) for (const n of v) {
          read(of, String(n));
          note(of, String(n));
        }
      else if (k === "text" && isObj(v)) {
        const { facts, ...rest } = v;
        read(of, JSON.stringify(facts ?? {}));
        for (const [f, x] of Object.entries((facts ?? {}) as Obj)) fact(of, f, String(x));
        held((facts ?? {}) as Obj);
        walk(rest, of, k, names);
      } else walk(v, of, k, names);
    }
  };

  for (const [key, value] of Object.entries(surface)) {
    if (NOT_READ.test(key)) continue;
    entry = key;
    read("", typeof value === "string" ? value : "");
    if (key.startsWith("coach.prompt.")) {
      prompt(
        String(value),
        surface[key.replace("coach.prompt.", "coach.input.")] as Obj | undefined,
      );
      continue;
    }
    if (/^(cold\.)?coach\.input/.test(key) && isObj(value)) {
      // (the context is a part of the prompt)
      const { richContext: _, ...rest } = value;
      walk(rest, "", "", []);
      continue;
    }
    if (/^coach\.(window|deepen)\./.test(key)) {
      // the facts of a pack are those of its items under the item's number
      const packs = (Array.isArray(value) ? value : [value]) as (Obj | null)[];
      for (const p of packs) {
        // (no pack, nothing said)
        if (p === null) continue;
        if (!isObj(p)) {
          read("", String(p));
          say("", String(p));
          continue;
        }
        const pack = (p["pack"] ?? p) as Obj;
        const items = (pack["items"] ?? []) as Obj[];
        const facts = Object.fromEntries(
          items.flatMap((x) =>
            Object.entries((x["facts"] ?? {}) as Obj).map(([k, v]) => [`${String(x["key"])}.${k}`, v]),
          ),
        );
        const own = pack["facts"] as Obj | undefined;
        const same = Object.entries(own ?? {}).filter(([k, v]) => facts[k] !== v);
        read("facts", JSON.stringify(own ?? {}));
        for (const [k, v] of same) say("facts of no item", `${k}: ${String(v)}`);
        const { facts: _f, findingIndex, ...rest } = pack;
        if (findingIndex !== undefined && !norm("sequence")) say("", `findingIndex ${String(findingIndex)}`);
        const { pack: _p, ...request } = p;
        row({ ...(p["pack"] ? request : {}), ...rest }, "", "pack");
      }
      continue;
    }
    if (typeof value === "string") {
      say("", value);
      continue;
    }
    walk(value, "", "", []);
  }
  return { said, used, whole, cutFrom, inFull, behind };
}
