/**
 * keptStores.ts — every place where something outlives the call that made it,
 * in what the action stack is built on: found on the syntax tree of every
 * module the stack's own files import, whoever wrote them.
 *
 * A place is a binding of a module (or of a factory the module calls once)
 * that a function writes to later:
 *  - a WeakMap, Map, WeakSet, Set, array or object of the module that some
 *    function puts something in;
 *  - a `let` of the module some function sets;
 *  - what a factory call keeps (`const x = perLoadout(...)`): the factory
 *    makes a container and hands out a function that writes to it.
 * What a module only fills while it loads is a table, and no place.
 *
 * What it does not see: a container put on an object it is handed, one in a
 * closure a function of a round makes (it goes with the round), and a write
 * through another name for the same container.
 *
 * Other ways to keep something are not looked for but refused
 * (`forbiddenStores`): a closure called where it is written, an object of a
 * class of our own, a factory under another name, one that hands the
 * container itself out.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import ts from "typescript";

export const SRC = resolve(import.meta.dirname, "../../src");

const parsed = new Map<string, ts.SourceFile>();
const sourceOf = (path: string): ts.SourceFile => {
  let file = parsed.get(path);
  if (!file)
    parsed.set(
      path,
      (file = ts.createSourceFile(
        path,
        readFileSync(path, "utf8"),
        ts.ScriptTarget.Latest,
        true,
      )),
    );
  return file;
};

/** The modules `from` reads values of, through every import. */
export function importClosure(from: readonly string[]): string[] {
  const seen = new Set<string>();
  const queue = [...from];
  for (let path = queue.pop(); path; path = queue.pop()) {
    if (seen.has(path)) continue;
    seen.add(path);
    const visit = (node: ts.Node): void => {
      const to =
        (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) ||
        (ts.isExportDeclaration(node) && !node.isTypeOnly)
          ? node.moduleSpecifier
          : ts.isCallExpression(node) &&
              node.expression.kind === ts.SyntaxKind.ImportKeyword
            ? node.arguments[0]
            : undefined;
      if (to && ts.isStringLiteral(to) && to.text.startsWith(".")) {
        const at = join(dirname(path), to.text);
        const file = [`${at}.ts`, `${at}.tsx`, `${at}/index.ts`].find(existsSync);
        if (file) queue.push(file);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceOf(path));
  }
  return [...seen].sort();
}

const CONTAINERS = new Set(["WeakMap", "Map", "WeakSet", "Set"]);
const WRITES = new Set(["set", "add", "push", "unshift", "splice", "fill"]);
const isFunction = (n: ts.Node): n is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(n) && "body" in n;

/** the names a function in `scope` writes to (`x.set(…)`, `x[k] = …`, `x = …`) */
function writtenInFunctions(scope: ts.Node): Set<string> {
  const out = new Set<string>();
  const rootName = (e: ts.Expression): string | undefined =>
    ts.isIdentifier(e)
      ? e.text
      : ts.isPropertyAccessExpression(e) ||
          ts.isElementAccessExpression(e) ||
          ts.isNonNullExpression(e) ||
          ts.isParenthesizedExpression(e)
        ? rootName(e.expression)
        : undefined;
  const visit = (node: ts.Node, inside: boolean): void => {
    if (inside) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        WRITES.has(node.expression.name.text)
      ) {
        const to = rootName(node.expression.expression);
        if (to) out.add(to);
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      ) {
        const to = rootName(node.left);
        if (to) out.add(to);
      }
      if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)
      ) {
        const to = rootName(node.operand);
        if (to) out.add(to);
      }
    }
    ts.forEachChild(node, (c) => visit(c, inside || isFunction(node)));
  };
  visit(scope, false);
  return out;
}

const bare = (e: ts.Expression | undefined): ts.Expression | undefined =>
  e && (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e))
    ? bare(e.expression)
    : e;
const makesContainer = (e: ts.Expression | undefined): boolean => {
  const x = bare(e);
  return (
    !!x &&
    ((ts.isNewExpression(x) &&
      ts.isIdentifier(x.expression) &&
      CONTAINERS.has(x.expression.text)) ||
      ts.isArrayLiteralExpression(x) ||
      ts.isObjectLiteralExpression(x))
  );
};

/** The containers (and `let`s) a body makes at its own level. */
function ownStores(body: ts.Node, lets = true): Set<string> {
  const own = new Set<string>();
  const gather = (n: ts.Node): void => {
    if (isFunction(n)) return;
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const isLet = (n.parent.flags & ts.NodeFlags.Let) !== 0;
      if ((lets && isLet) || makesContainer(n.initializer)) own.add(n.name.text);
    }
    ts.forEachChild(n, gather);
  };
  ts.forEachChild(body, gather);
  return own;
}

/** The functions of a module that hand out one which keeps something: they
 * make a container (or a `let`) of their own and an inner function writes it. */
function factoriesOf(file: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const look = (name: string, body: ts.Node | undefined) => {
    if (!body) return;
    const own = ownStores(body);
    const written = writtenInFunctions(body);
    if ([...own].some((n) => written.has(n))) out.add(name);
  };
  for (const s of file.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) look(s.name.text, s.body);
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations) {
        const init = bare(d.initializer);
        if (ts.isIdentifier(d.name) && init && isFunction(init))
          look(d.name.text, init.body);
      }
  }
  return out;
}

const lineOf = (file: ts.SourceFile, node: ts.Node): number =>
  file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

export interface KeptStore {
  /** `utils/talents.ts#talentsOfCache` */
  at: string;
  /** WeakMap, Map, …, `let`, or the factory's name */
  kind: string;
  /** the line its container is made on, from 1 */
  line: number;
}

export function keptStores(files: readonly string[]): KeptStore[] {
  const factories = new Map<string, Set<string>>();
  for (const f of files) factories.set(f, factoriesOf(sourceOf(f)));
  const factoryNames = new Set([...factories.values()].flatMap((s) => [...s]));
  const out: KeptStore[] = [];
  for (const path of files) {
    const file = sourceOf(path);
    const written = writtenInFunctions(file);
    const at = (name: string) => `${relative(SRC, path)}#${name}`;
    for (const s of file.statements) {
      if (!ts.isVariableStatement(s)) continue;
      const isLet = (s.declarationList.flags & ts.NodeFlags.Let) !== 0;
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const { text } = d.name;
        const init = bare(d.initializer);
        if (written.has(text) && (isLet || makesContainer(init)))
          out.push({
            at: at(text),
            kind: isLet
              ? "let"
              : init && ts.isNewExpression(init)
                ? init.expression.getText()
                : "literal",
            line: lineOf(file, d.initializer ?? d),
          });
        else if (
          init &&
          ts.isCallExpression(init) &&
          ts.isIdentifier(init.expression) &&
          factoryNames.has(init.expression.text)
        )
          out.push({
            at: at(text),
            kind: init.expression.text,
            line: lineOf(file, init),
          });
      }
    }
  }
  return out;
}

const PLATFORM = new Set([
  ...CONTAINERS,
  ..."RegExp Date Error URL TextEncoder TextDecoder Intl Uint8Array Uint32Array Float64Array".split(" "),
]);

/** Ways of keeping something between two calls that `keptStores` would not
 * find: not to be used in these modules, whatever they keep. */
export function forbiddenStores(
  files: readonly string[],
  text?: (path: string) => string,
): string[] {
  const parse = (path: string) =>
    text
      ? ts.createSourceFile(path, text(path), ts.ScriptTarget.Latest, true)
      : sourceOf(path);
  const factories = new Set(
    files.flatMap((f) => [...factoriesOf(parse(f)), ...handingOut(parse(f))]),
  );
  const givesContainer = new Set(files.flatMap((f) => [...handingOut(parse(f))]));
  const out: string[] = [];
  for (const path of files) {
    const file = parse(path);
    const written = writtenInFunctions(file);
    const where = (node: ts.Node, why: string) =>
      out.push(`${relative(SRC, path)}:${lineOf(file, node)} ${why}`);
    for (const s of file.statements) {
      if (ts.isImportDeclaration(s) && !s.importClause?.isTypeOnly) {
        const named = s.importClause?.namedBindings;
        if (named && ts.isNamedImports(named))
          for (const e of named.elements)
            if (e.propertyName && factories.has(e.propertyName.text))
              where(e, `${e.propertyName.text} under another name`);
      }
      if (ts.isClassDeclaration(s))
        for (const m of s.members)
          if (
            ts.isPropertyDeclaration(m) &&
            m.modifiers?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword) &&
            makesContainer(m.initializer)
          )
            where(m, "a container on a class");
      if (!ts.isVariableStatement(s)) continue;
      for (const d of s.declarationList.declarations) {
        const init = bare(d.initializer);
        if (!init) continue;
        if (ts.isNewExpression(init)) {
          const name = init.expression.getText(file).split(".")[0]!;
          if (!PLATFORM.has(name)) where(init, `an object of ${name}`);
        }
        if (ts.isIdentifier(init) && factories.has(init.text))
          where(init, `${init.text} under another name`);
        if (!ts.isCallExpression(init)) continue;
        const callee = bare(init.expression);
        if (callee && isFunction(callee) && callee.body) {
          if (keepsInside(callee.body)) where(init, "a closure that keeps");
        } else if (
          callee &&
          ts.isIdentifier(callee) &&
          givesContainer.has(callee.text) &&
          ts.isIdentifier(d.name) &&
          written.has(d.name.text)
        )
          where(init, `a container out of ${callee.text}`);
      }
    }
  }
  return out;
}

/** Does this body make something of its own that an inner function writes to? */
function keepsInside(body: ts.Node): boolean {
  const own = ownStores(body);
  const written = writtenInFunctions(body);
  return [...own].some((n) => written.has(n));
}

/** The functions of a module whose answer is a container they made. */
function handingOut(file: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const look = (name: string, fn: ts.FunctionLikeDeclaration) => {
    const own = fn.body ? ownStores(fn.body, false) : new Set<string>();
    let gives = false;
    const isOurs = (e: ts.Expression | undefined) => {
      const x = bare(e);
      return (
        (x && ts.isNewExpression(x) && makesContainer(x)) ||
        (!!x && ts.isIdentifier(x) && own.has(x.text))
      );
    };
    const visit = (n: ts.Node): void => {
      if (n !== fn.body && isFunction(n)) return;
      if (ts.isReturnStatement(n) && isOurs(n.expression)) gives = true;
      ts.forEachChild(n, visit);
    };
    if (fn.body && ts.isBlock(fn.body)) visit(fn.body);
    else if (fn.body && isOurs(fn.body as ts.Expression)) gives = true;
    if (gives) out.add(name);
  };
  for (const s of file.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) look(s.name.text, s);
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations) {
        const init = bare(d.initializer);
        if (ts.isIdentifier(d.name) && init && isFunction(init))
          look(d.name.text, init);
      }
  }
  return out;
}
