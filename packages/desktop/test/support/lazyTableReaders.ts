/**
 * lazyTableReaders.ts — two lists read off the renderer's program by the type
 * checker.
 *
 * `keptSites`: every place in the renderer that keeps something it
 * computed, and whether computing it reads one of the three tables analysis
 * loads in the background (spell names, talents, hero talents).
 *
 * "Reads" is followed through the program by the type checker: from the
 * callback, to every function and constant it names, to what those name, down
 * to the variables the tables live in. It errs to one side: a function that
 * can reach a table on some path counts as reading it.
 *
 * For what a module keeps, the functions that write to it are followed the
 * same way; one that stores what a function handed to it returned reads
 * `given`. Anything but "reads nothing" needs a reason and a test.
 *
 * `modelEntries`: every call that sends something to a model, stores, copies
 * or exports it, and whether the function around it has awaited
 * `loadAnalysisData()` by then.
 *
 * `modelEntries` sees direct calls of the methods in `SENDS` only: not a
 * destructured method, not bracket access, not `analysis.setFlag`,
 * `bugReport.create` or `app.saveTextFile` (these hand over what is stored
 * already). An await inside a branch counts as a gate, and of a proof only the
 * test's title is checked.
 *
 * What neither sees: a name kept in a closure of a module-level constant,
 * a cache in a class instance, a value put in `ref.current`, state an effect
 * fills, and what a worker keeps for itself.
 */
import { relative, resolve } from "node:path";

import ts from "typescript";

const ROOT = resolve(import.meta.dirname, "../..");
export const RENDERER = resolve(ROOT, "src/renderer/src");

/** Where the tables live: `file` ends with, variable name. */
const TABLES: ReadonlyArray<readonly [file: string, name: string]> = [
  ["analysis/src/data/spellEffectData.ts", "spellNamesMap"],
  ["analysis/src/data/talentStrings.ts", "nodeMaps"],
  ["analysis/src/utils/talents.ts", "heroTalentMap"],
];
const HOOKS = new Set([
  "useAnalysisData",
  "useAnalysisDataState",
  "useAnalysisDataEpoch",
]);
const KEEPING_HOOKS = new Set(["useMemo", "useCallback", "useState", "useRef"]);

export interface KeptSite {
  /** `report/components/MatchReport.tsx#MatchReport.vulnBands` */
  at: string;
  kind: string;
  /** the tables the computation can reach */
  reads: string[];
  /** memos only: the readiness hook's value is among the deps */
  waits: boolean;
}

const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(n) && "body" in n;

export interface ModelEntry {
  /** `report/components/MatchReport.tsx#MatchReport.runWindowAi` */
  at: string;
  /** `analysis.run`, `clipboard.writeText`, … */
  call: string;
  /** `loadAnalysisData()` was awaited earlier in the same function */
  awaits: boolean;
}

/** Calls of the bridge that hand main something to send, store or export. */
const SENDS: Readonly<Record<string, readonly string[]>> = {
  analysis: ["run", "deepen", "analyzeWindow"],
  compare: ["run"],
  chat: ["send"],
  learning: ["consolidate"],
  matches: ["exportImage"],
  clipboard: ["writeText"],
};

let scanned: { sites: KeptSite[]; entries: ModelEntry[] } | undefined;
export const keptSites = (): KeptSite[] => (scanned ??= scan()).sites;
export const modelEntries = (): ModelEntry[] => (scanned ??= scan()).entries;

function scan(): { sites: KeptSite[]; entries: ModelEntry[] } {
  const config = ts.getParsedCommandLineOfConfigFile(
    resolve(ROOT, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
  )!;
  const files = config.fileNames.filter(
    (f) => f.startsWith(RENDERER) && !/\.test\.tsx?$/.test(f),
  );
  const program = ts.createProgram(files, config.options);
  const checker = program.getTypeChecker();

  const tableOf = (d: ts.Declaration): string | undefined => {
    const name = ts.getNameOfDeclaration(d)?.getText();
    const file = d.getSourceFile().fileName;
    return TABLES.find(([f, n]) => n === name && file.endsWith(f))?.[1];
  };
  const ours = (d: ts.Declaration) =>
    !d.getSourceFile().isDeclarationFile &&
    !d.getSourceFile().fileName.includes("/node_modules/");

  const resolved = (node: ts.Node): ts.Symbol | undefined => {
    let s = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    return s;
  };
  /** What using this declaration runs: a function's body, a constant's
   * initializer, a method, a property's value. A value a hook of the same
   * component keeps is not followed: it is a site of its own. */
  const followed = (d: ts.Declaration): ts.Node | undefined => {
    if (isFn(d)) return d.body;
    if (ts.isVariableDeclaration(d)) {
      const init = d.initializer;
      if (!init) return undefined;
      if (ts.isCallExpression(init) && hookName(init)) return undefined;
      return init;
    }
    if (ts.isPropertyAssignment(d)) return d.initializer;
    if (ts.isClassDeclaration(d)) return d;
    return undefined;
  };

  // declaration -> what it names; then reachability over that graph
  const edges = new Map<ts.Declaration, Set<ts.Declaration>>();
  const named = (root: ts.Node): Set<ts.Declaration> => {
    const out = new Set<ts.Declaration>();
    const visit = (n: ts.Node): void => {
      if (ts.isTypeNode(n) || ts.isInterfaceDeclaration(n)) return;
      if (ts.isIdentifier(n) && n.parent)
        for (const d of resolved(n)?.declarations ?? [])
          if (ours(d) && (tableOf(d) || followed(d))) out.add(d);
      ts.forEachChild(n, visit);
    };
    visit(root);
    return out;
  };
  const edgesOf = (d: ts.Declaration): Set<ts.Declaration> => {
    let e = edges.get(d);
    if (!e) {
      const body = tableOf(d) ? undefined : followed(d);
      edges.set(d, (e = body ? named(body) : new Set()));
    }
    return e;
  };
  const readsOf = (root: ts.Node): string[] => {
    const seen = new Set<ts.Declaration>();
    const found = new Set<string>();
    const queue = [...named(root)];
    for (let d = queue.pop(); d; d = queue.pop()) {
      if (seen.has(d)) continue;
      seen.add(d);
      const table = tableOf(d);
      if (table) found.add(table);
      else queue.push(...edgesOf(d));
    }
    return [...found].sort();
  };

  const hookName = (call: ts.CallExpression): string | undefined => {
    const e = ts.isPropertyAccessExpression(call.expression)
      ? call.expression.name
      : call.expression;
    return ts.isIdentifier(e) && KEEPING_HOOKS.has(e.text) ? e.text : undefined;
  };
  const isReadiness = (n: ts.Node): boolean => {
    if (!ts.isIdentifier(n)) return false;
    return (resolved(n)?.declarations ?? []).some((d) => {
      if (!ts.isVariableDeclaration(d) || !d.initializer) return false;
      const init = d.initializer;
      // `useAnalysisData()`, or `state === "ready"` of the three-state one
      return ts.isCallExpression(init)
        ? HOOKS.has(init.expression.getText())
        : ts.isBinaryExpression(init) && isReadiness(init.left);
    });
  };
  const nameOf = (node: ts.Node): string => {
    const parts: string[] = [];
    for (let n: ts.Node | undefined = node; n; n = n.parent) {
      if (ts.isVariableDeclaration(n)) parts.unshift(n.name.getText());
      else if (ts.isFunctionDeclaration(n) && n.name)
        parts.unshift(n.name.text);
    }
    return parts.join(".").replace(/\s+/g, " ") || "(unnamed)";
  };

  /** a string, a number, a function, a promise of nothing: no reading */
  const isPlain = (t: ts.Type): boolean =>
    t.isUnion()
      ? t.types.every(isPlain)
      : (t.flags &
          (ts.TypeFlags.StringLike |
            ts.TypeFlags.NumberLike |
            ts.TypeFlags.BooleanLike |
            ts.TypeFlags.Null |
            ts.TypeFlags.Undefined |
            ts.TypeFlags.Void)) !==
          0 || t.getCallSignatures().length > 0;
  /** What the functions that write to `kept` can read: a write is an
   * assignment to it or `.set` / `.add` / `.push` on it. */
  const readsOfWriters = (
    file: ts.SourceFile,
    kept: ts.VariableDeclaration,
  ): string[] => {
    const found = new Set<string>();
    const isKept = (e: ts.Expression): boolean =>
      ts.isIdentifier(e) &&
      (resolved(e)?.declarations ?? []).includes(kept as ts.Declaration);
    const visit = (n: ts.Node, fns: readonly ts.Node[]): void => {
      const inside = isFn(n) ? [...fns, n] : fns;
      const writes =
        (ts.isBinaryExpression(n) &&
          n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          isKept(n.left)) ||
        (ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          ["set", "add", "push"].includes(n.expression.name.text) &&
          isKept(n.expression.expression));
      if (writes && inside[0]) {
        const fn = inside[0] as ts.FunctionLikeDeclaration;
        for (const r of readsOf(fn.body!)) found.add(r);
        // …or an object that was handed in is stored as it came
        const value = ts.isBinaryExpression(n)
          ? n.right
          : (n as ts.CallExpression).arguments.at(-1);
        const handedIn = (m: ts.Node): boolean => {
          if (ts.isIdentifier(m)) {
            const d = resolved(m)?.declarations?.[0];
            const type = d && ts.isParameter(d) && checker.getTypeAtLocation(m);
            if (type && !isPlain(type)) return true;
          }
          return !isFn(m) && (ts.forEachChild(m, handedIn) ?? false);
        };
        if (value && handedIn(value)) found.add("given");
        const given = new Set(fn.parameters.map((p) => p.name.getText()));
        const calls = (m: ts.Node): void => {
          if (
            ts.isCallExpression(m) &&
            ts.isIdentifier(m.expression) &&
            given.has(m.expression.text)
          )
            found.add("given");
          ts.forEachChild(m, calls);
        };
        calls(fn.body!);
      }
      ts.forEachChild(n, (c) => visit(c, inside));
    };
    visit(file, []);
    return [...found].sort();
  };

  /** The `loadAnalysisData()` a call stands behind: awaited before it, in one
   * of the functions around it. */
  const awaitsTables = (call: ts.Node): boolean => {
    for (let fn: ts.Node | undefined = call.parent; fn; fn = fn.parent) {
      if (!isFn(fn)) continue;
      let awaited = false;
      const visit = (n: ts.Node): void => {
        if (n !== fn && isFn(n)) return;
        if (
          ts.isAwaitExpression(n) &&
          ts.isCallExpression(n.expression) &&
          n.expression.expression.getText() === "loadAnalysisData" &&
          n.end < call.getStart()
        )
          awaited = true;
        ts.forEachChild(n, visit);
      };
      ts.forEachChild(fn, visit);
      if (awaited) return true;
    }
    return false;
  };
  const sendOf = (n: ts.CallExpression): string | undefined => {
    if (!ts.isPropertyAccessExpression(n.expression)) return undefined;
    const method = n.expression.name.text;
    const from = n.expression.expression;
    const surfaces = Object.keys(SENDS).filter((s) =>
      SENDS[s]!.includes(method),
    );
    if (surfaces.length === 0) return undefined;
    // `bridge().analysis.run(…)`, or `ai.run(…)` of a name bound to it
    const named = ts.isPropertyAccessExpression(from)
      ? from.name.text
      : ts.isIdentifier(from)
        ? (resolved(from)?.declarations ?? [])
            .map((d) => {
              // The batch uses const { analysis, compare } = bridge().
              if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent))
                return (d.propertyName ?? d.name).getText();
              return ts.isVariableDeclaration(d) && d.initializer
                ? /\.(\w+)\W*$/.exec(d.initializer.getText())?.[1]
                : undefined;
            })
            .find(Boolean)
        : // `(bridge() as X).learning` and the like
          /\.(\w+)\W*$/.exec(from.getText())?.[1];
    const surface = surfaces.find((s) => s === named);
    return surface && `${surface}.${method}`;
  };

  const out: KeptSite[] = [];
  const entries: ModelEntry[] = [];
  for (const path of files) {
    const file = program.getSourceFile(path)!;
    const at = (n: ts.Node) =>
      `${relative(RENDERER, path).replaceAll("\\", "/")}#${nameOf(n)}`;
    const visit = (n: ts.Node): void => {
      const kind = ts.isCallExpression(n) ? hookName(n) : undefined;
      if (kind) {
        const [what, deps] = (n as ts.CallExpression).arguments;
        const reads = what ? readsOf(what) : [];
        if (reads.length > 0)
          out.push({
            at: at(n),
            kind,
            reads,
            waits:
              !!deps &&
              ts.isArrayLiteralExpression(deps) &&
              deps.elements.some(isReadiness),
          });
      }
      const call = ts.isCallExpression(n) ? sendOf(n) : undefined;
      if (call) entries.push({ at: at(n), call, awaits: awaitsTables(n) });
      ts.forEachChild(n, visit);
    };
    visit(file);
    // what the module itself keeps: a container, or a `let`
    for (const s of file.statements) {
      if (!ts.isVariableStatement(s)) continue;
      const isLet = (s.declarationList.flags & ts.NodeFlags.Let) !== 0;
      for (const d of s.declarationList.declarations) {
        const init = d.initializer;
        const container =
          init && ts.isNewExpression(init) && !init.arguments?.length
            ? init.expression.getText()
            : undefined;
        if (isLet || (container && /^(Weak)?(Map|Set)$/.test(container)))
          out.push({
            at: at(d),
            kind: `module ${isLet ? "let" : container}`,
            reads: readsOfWriters(file, d),
            waits: false,
          });
      }
    }
  }
  const byPlace = (a: { at: string }, b: { at: string }) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
  return { sites: out.sort(byPlace), entries: entries.sort(byPlace) };
}
