import assert from "node:assert/strict";
import test from "node:test";

import ts from "typescript";

import { accesses } from "./state-coverage.mjs";

test("tracks frame aliases and excludes identically named combat data", () => {
  const text = `
    function frame() { return { units: [], unit() {}, facts() {} }; }
    const other = { units: [] };
    const alias = frame();
    const { units: renamed } = alias;
    alias["unit"]();
    alias.facts();
    other.units;
  `;
  const options = { noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === "case.ts"
    ? ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true) : undefined;
  const program = ts.createProgram(["case.ts"], options, host);
  const source = program.getSourceFile("case.ts");
  const rows = accesses(source, program.getTypeChecker(), d => d.pos < text.indexOf("const other"));
  assert.deepEqual(rows.map(r => r.key), ["units", "unit", "facts"]);
});
