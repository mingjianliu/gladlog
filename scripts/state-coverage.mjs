// Count typed access sites, not executions. Serialized audit fixtures and
// arbitrary 'any' values have no RoundState declaration and are out of scope.
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const producer = "packages/analysis/src/utils/roundState.ts";
const keys = new Set(["facts", "unit", "units", "cooldownAt", "canPress"]);
export function accesses(source, checker, owns) {
  const sites = [];
  function record(receiver, key, node) {
    if (!keys.has(key)) return;
    const prop = checker.getNonNullableType(checker.getTypeAtLocation(receiver)).getProperty(key);
    if (prop?.declarations?.some(owns))
      sites.push({ key, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
  }
  function visit(node) {
    if (ts.isPropertyAccessExpression(node)) record(node.expression, node.name.text, node);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      record(node.expression, node.argumentExpression.text, node);
    if (ts.isObjectBindingPattern(node)) {
      for (const field of node.elements)
        record(node, (field.propertyName ?? field.name).text, field);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return sites;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = ts.sys.readDirectory(root, [".ts", ".tsx"], ["**/node_modules/**", "**/*.test.*", "**/*.d.ts"],
    ["packages/analysis/src", "packages/eval/scripts", "packages/eval/src", "packages/desktop/src"]);
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, resolveJsonModule: true, skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const readers = [], legacy = [];
  for (const path of files) {
    const file = relative(root, path);
    if (file === producer) continue;
    const sites = accesses(program.getSourceFile(path), checker,
      d => relative(root, d.getSourceFile().fileName) === producer);
    for (const { key, line } of sites) {
      console.log(file + ":" + line, key);
      if (key === "unit" || key === "units") legacy.push(file + ":" + key);
      else readers.push(file);
    }
  }
  console.log(readers.length, "unified reads,", legacy.length, "snapshot reads");
  // Keep the raw export for offline replay, and a separate effect
  // reference for checking the unified reader. Pin both exceptions.
  const expected = ["effectCoverageAudit.ts:unit", "scan.ts:units"]
    .map(path => "packages/eval/scripts/roundState/" + path);
  if (JSON.stringify(legacy.sort()) !== JSON.stringify(expected))
    throw Error("Review changed snapshot readers");
  for (const required of ["RoundOverview.tsx", "RoundInspector.tsx", "rescueState.ts", "alternatives.ts", "factCapture.ts", "scan.ts"])
    if (!readers.some(file => file.endsWith("/" + required))) throw Error("Missing typed reads in " + required);
}
