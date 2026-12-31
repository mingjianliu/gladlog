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

type Slip = { at: ts.Expression; type: ts.Type };
const EQUALS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

/** What a node takes the truth of, or passes on to where nobody can see any
 * more that it is a reading (`unknown`, `any`: a truth helper, JSON). */
function tested(node: ts.Node, checker: ts.TypeChecker): Slip[] {
  const as = (...es: ts.Expression[]): Slip[] =>
    es.map((at) => ({ at, type: checker.getTypeAtLocation(at) }));
  if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node))
    return as(node.expression);
  if (ts.isForStatement(node) || ts.isConditionalExpression(node))
    return node.condition ? as(node.condition) : [];
  if (ts.isPrefixUnaryExpression(node))
    return node.operator === ts.SyntaxKind.ExclamationToken ? as(node.operand) : [];
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    if (
      kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      kind === ts.SyntaxKind.BarBarToken
    )
      return as(node.left);
    const isBoolean = (e: ts.Expression) =>
      !!(checker.getTypeAtLocation(e).flags & ts.TypeFlags.BooleanLike);
    return EQUALS.has(kind) && (isBoolean(node.left) || isBoolean(node.right))
      ? as(node.left, node.right)
      : [];
  }
  // an assertion takes the three answers' own type away (`as unknown`, `as any`)
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
    return as(node.expression);
  if (!ts.isCallExpression(node)) return [];
  // (`Boolean` under any name)
  const isBooleanItself = (e: ts.Expression) =>
    checker.getTypeAtLocation(e).symbol?.name === "BooleanConstructor";
  const { expression, arguments: args } = node;
  // handed to a parameter that takes anything
  const params = checker.getResolvedSignature(node)?.parameters ?? [];
  const blind = args.filter((arg, i) => {
    const param = params[Math.min(i, params.length - 1)];
    if (!param || ts.isSpreadElement(arg)) return false;
    let type = checker.getTypeOfSymbolAtLocation(param, node);
    if (i >= params.length - 1 && checker.isArrayType(type))
      type = checker.getTypeArguments(type as ts.TypeReference)[0] ?? type;
    return !!(type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any));
  });
  const out = as(...blind);
  const [arg] = args;
  if (isBooleanItself(expression))
    return arg && !blind.includes(arg) ? [...out, ...as(arg)] : out;
  const method = ts.isPropertyAccessExpression(expression)
    ? expression.name.text
    : ts.isElementAccessExpression(expression) &&
        ts.isStringLiteralLike(expression.argumentExpression)
      ? expression.argumentExpression.text
      : "";
  if (!TESTED_BY.has(method) || !arg) return out;
  // whatever stands there as the test: by what it returns, and `Boolean` by
  // what it is given
  if (isBooleanItself(arg)) {
    const [item] = checker.getTypeArguments(
      checker.getTypeAtLocation(
        (expression as ts.AccessExpression).expression,
      ) as ts.TypeReference,
    );
    return item ? [...out, { at: arg, type: item }] : out;
  }
  for (const sig of checker.getTypeAtLocation(arg).getCallSignatures())
    out.push({ at: arg, type: sig.getReturnType() });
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
      for (const { at: e, type } of tested(node, checker)) {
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
  const j = rs.filter(Boolean);
  const k = rs.some(Boolean);
  const l = rs.some(function () { return r; });
  const m2 = [1].some(ask);
  const truth = (x: unknown) => !!x;
  const n = truth(r);
  const o = !!JSON.parse(JSON.stringify(r));
  const p = r == true;
  if (r as unknown) return 2;
  if (r as any) return 3;
  const bool = Boolean;
  const q = rs.some(bool);
  const s = bool(r);
  const t = Boolean(r as unknown);
  const u = rs["some"](() => r);
  return [a, b, c, d, e, f, g, h, i, j, k, l, m2, n, o, p, q, s, t, u];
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
      5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25,
      27, 28, 29, 30,
    ]);
  }, 60_000);

  it("产品源码里一处都没有", () => {
    expect(readFileSync(HOME, "utf8")).toContain("export interface Readiness");
    expect(slips()).toEqual([]);
  }, 60_000);
});
