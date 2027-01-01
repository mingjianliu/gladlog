import { setActionStack } from "@gladlog/analysis/src/actionWindows/enable"; import { registerStackProvider, stackProvider } from "@gladlog/analysis/src/utils/stackReadiness"; import { ensureAnalysisData } from "@gladlog/analysis";
import { productSurface, storedRounds } from "../test/support/productSurface"; import { inWorld } from "../test/support/threeWorlds"; import { AFTER_1215, writtenRound } from "../test/support/writtenRounds";
await ensureAnalysisData(); const real = stackProvider(); let n = 0; const all = new Map<string, Set<string>>();
const KEY = process.argv[2];
for (const raw of [writtenRound(AFTER_1215), writtenRound(AFTER_1215, "paladin"), writtenRound(AFTER_1215, "shaman", "havoc")]) { const { source } = storedRounds(raw)[0]!; setActionStack("D", { unknown: "drop" }); Error.stackTraceLimit = 60;
 const wrap = (q: string, f: any) => (...a: any[]) => { const fns = new Error().stack!.split("\n").slice(2).map((l) => /at (?:async )?(?:new )?([\w.$]+) .*\/src\/(.*?)(?:\?.*)?:\d+:\d+\)/.exec(l)).filter(Boolean).map((m) => `${m![2]}:${m![1]!.split(".").pop()}`); for (const s of new Set(fns)) { const set = all.get(s) ?? new Set(); all.set(s, set.add(`${q} ${a[2]}`)); } return f(...a); };
 registerStackProvider({ ...real, ...Object.fromEntries(["cooldown", "control", "gcd", "reach", "life"].map((q) => [q, wrap(q, (real as any)[q])])) } as never);
 await productSurface({ ...structuredClone(source), id: `x${n++}` }, { rawText: raw, menus: true, want: (e) => !/^(inspector|actionReview|cold)/.test(e) }); registerStackProvider(real); }
for (const [s, q] of [...all].sort()) if (!KEY || s.includes(KEY)) console.log(s, q.size);
