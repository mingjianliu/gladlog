/**
 * "None of them was to be had": a sentence over a set of buttons is not said
 * while one of them is undecided. Each such string of the product has a row
 * (`support/negations.ts`) with what takes the sentence away.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { NEGATIONS, NONE_OF } from "./support/negations";
import { PACKAGES, productFiles } from "./support/readinessReaders";

const textOf = new Map(
  productFiles().map((f) => [relative(PACKAGES, f), readFileSync(f, "utf8")]),
);

/** the module's function or constant a string stands in */
function stringsIn(path: string, text: string): string[] {
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out: string[] = [];
  const visit = (node: ts.Node, of: string): void => {
    let name = of;
    if (ts.isFunctionDeclaration(node) && node.name && node.parent === file)
      name = node.name.text;
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.parent.parent.parent === file
    )
      name = node.name.text;
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node) ||
        ts.isJsxText(node)) &&
      /\s/.test(node.text.trim()) &&
      NONE_OF.test(node.text)
    )
      out.push(`${path}#${name}`);
    ts.forEachChild(node, (c) => visit(c, name));
  };
  visit(file, "");
  return out;
}

describe("集合推出的否定句", () => {
  it("每一处都在表里,表里没有多余的", () => {
    // (the Chinese strings are the English ones' by key: `i18n` holds the two)
    const found = new Set(
      [...textOf].flatMap(([path, text]) =>
        path.includes("i18n/zh/") ? [] : stringsIn(path, text),
      ),
    );
    expect([...found].filter((at) => !NEGATIONS[at]).sort()).toEqual([]);
    expect(Object.keys(NEGATIONS).filter((at) => !found.has(at))).toEqual([]);
  });

  it("靠守卫撤掉的,守卫还在那里", () => {
    const gone = Object.entries(NEGATIONS).flatMap(([at, how]) =>
      "guard" in how &&
      !textOf.get(how.in ?? at.split("#")[0]!)?.includes(how.guard)
        ? [`${at}: ${how.guard}`]
        : [],
    );
    expect(gone).toEqual([]);
  });

  it("写成没有调用者的,确实没有", () => {
    const called = Object.entries(NEGATIONS).flatMap(([at, how]) => {
      if (!("dead" in how)) return [];
      const name = at.split("#")[1]!;
      const calls = [...textOf.values()].reduce(
        (n, t) => n + [...t.matchAll(new RegExp(`(?<!function )\\b${name}\\(`, "g"))].length,
        0,
      );
      // (one dead writer may call another)
      return calls > 0 && name !== "fmtDefensives" ? [`${at}: ${calls}`] : [];
    });
    expect(called).toEqual([]);
  });

  it.each([
    ["no major defensives", true],
    ["(all on CD)", true],
    ["no damage landed", false],
    ["这一轮没有可用的减伤技能", true],
  ])("认得出:%s", (text, want) => {
    expect(NONE_OF.test(text)).toBe(want);
  });
});
