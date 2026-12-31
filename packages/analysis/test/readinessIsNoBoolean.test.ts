/**
 * A `Readiness` (`utils/stackReadiness.ts`) is three answers, and an object is
 * always truthy: `if (cdReadiness(…))` compiles and says "in hand" for a
 * button that is down. Every reader has to say which yes it takes
 * (`Say.ready` / `Say.down`). The compiler does not refuse the slip, so this
 * reads the types of everything standing where a yes or no is wanted.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = resolve(import.meta.dirname, "../src");
const HOME = join(SRC, "utils/stackReadiness.ts");
const PROBE = join(SRC, "utils/__probe.ts");
const TESTED_BY = new Set(
  "filter some every find findIndex findLast findLastIndex".split(" "),
);

/** The expressions whose truth a node asks for. */
function tested(node: ts.Node): ts.Expression[] {
  if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node))
    return [node.expression];
  if (ts.isForStatement(node) || ts.isConditionalExpression(node))
    return node.condition ? [node.condition] : [];
  if (ts.isPrefixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.ExclamationToken ? [node.operand] : [];
  if (ts.isBinaryExpression(node))
    return [
      ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken,
    ].includes(node.operatorToken.kind)
      ? [node.left]
      : [];
  if (!ts.isCallExpression(node)) return [];
  const [arg] = node.arguments;
  const { expression } = node;
  if (ts.isIdentifier(expression) && expression.text === "Boolean")
    return arg ? [arg] : [];
  if (
    !ts.isPropertyAccessExpression(expression) ||
    !TESTED_BY.has(expression.name.text) ||
    !arg ||
    !ts.isArrowFunction(arg)
  )
    return [];
  if (!ts.isBlock(arg.body)) return [arg.body];
  const out: ts.Expression[] = [];
  const walk = (n: ts.Node): void => {
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression);
    else if (!ts.isFunctionLike(n)) ts.forEachChild(n, walk);
  };
  ts.forEachChild(arg.body, walk);
  return out;
}

/** "Was it asked at all" of a reading that may be missing: what follows takes
 * the reading itself. */
const onlyAsksIfThere = (e: ts.Expression): boolean => {
  const { parent } = e;
  const then = ts.isConditionalExpression(parent)
    ? parent.whenTrue
    : ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
      ? parent.right
      : undefined;
  return !!then && new RegExp(`\\b${e.getText()}\\b`).test(then.getText());
};

function slips(probe = ""): string[] {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => join(SRC, f));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    resolveJsonModule: true,
    skipLibCheck: true,
    noEmit: true,
    types: ["node"],
  };
  const host = ts.createCompilerHost(options, true);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (f) => f === PROBE || fileExists(f);
  host.getSourceFile = (f, target, ...rest) =>
    f === PROBE
      ? ts.createSourceFile(f, probe, target, true)
      : getSourceFile(f, target, ...rest);
  const program = ts.createProgram(probe ? [PROBE] : files, options, host);
  const checker = program.getTypeChecker();
  const isReadiness = (t: ts.Type): boolean =>
    t.isUnion()
      ? t.types.some(isReadiness)
      : t.symbol?.name === "Readiness" &&
        !!t.symbol.declarations?.some((d) => d.getSourceFile().fileName === HOME);
  const found: string[] = [];
  for (const file of probe ? [PROBE] : files) {
    const sf = program.getSourceFile(file)!;
    const walk = (node: ts.Node): void => {
      for (const e of tested(node)) {
        const type = checker.getTypeAtLocation(e);
        if (!isReadiness(type)) continue;
        if (type.isUnion() && onlyAsksIfThere(e)) continue;
        const { line } = sf.getLineAndCharacterOfPosition(e.getStart());
        found.push(`${file.slice(SRC.length + 1)}:${line + 1} ${e.getText()}`);
      }
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }
  return found;
}

describe("三态读数不能当布尔用", () => {
  it("尺子自己:每一种拿真假的写法都认得,按说法取的和只问有没有的放行", () => {
    const probe = `import { type Readiness, STANDING } from "./stackReadiness";
declare const r: Readiness; declare const m: Readiness | undefined;
declare const rs: Readiness[]; declare const ask: (n: number) => Readiness;
export function bad() {
  if (ask(0)) return 1;
  while (ask(1)) break;
  const a = ask(1) ? 1 : 2;
  const b = !ask(1);
  const c = ask(1) && 1;
  const d = ask(1) || 1;
  const e = Boolean(ask(1));
  const f = rs.filter((x) => x);
  const g = [1].some((n) => { return ask(n); });
  const h = m ? 1 : 2;
  const i = !m;
  return [a, b, c, d, e, f, g, h, i];
}
export const good = [
  STANDING.ready(r) && 1,
  rs.filter((x) => STANDING.ready(x)),
  m && STANDING.ready(m),
  m ? STANDING.down(m) : 0,
  m ?? r,
];
`;
    expect(slips(probe).map((s) => Number(/:(\d+) /.exec(s)![1]))).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
  }, 60_000);

  it("产品源码里一处都没有", () => {
    expect(readFileSync(HOME, "utf8")).toContain("export interface Readiness");
    expect(slips()).toEqual([]);
  }, 60_000);
});
