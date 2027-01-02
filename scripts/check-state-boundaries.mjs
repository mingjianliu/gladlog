// Downstream rendering and coaching may consume facts, but a second event
// reader or timer needs a reviewed exception. Never auto-update the inventory.
import { createHash } from "node:crypto";
import { readdirSync,readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const roots = [
  "packages/analysis/src/analysis/candidates",
  "packages/analysis/src/context",
  "packages/desktop/src/renderer/src",
];
const raw = new Set(["castStartEvents", "spellCastEvents", "auraEvents"]);
const producers = new Set([
  "chargeStateAt", "simulateCharges", "isPressOfCooldown", "castCompletionTimes",
  "castBarOutcomesOf", "guardianSpiritCastCooldownSeconds", "makeReplayCooldown",
  "makeReplayControl", "radianceTrigger", "companionTriggerOf", "ownPressedShieldRunSpansMs",
]);
const timer = /^(?:cooldown(?:Seconds|Ms|S)?|recharge(?:Seconds|Ms|S)?|cdSeconds|cdMs|readyMs)$/i;
const comparisons = new Set([
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);
const arithmetic = new Set([
  ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
]);
const access = (n) => ts.isPropertyAccessExpression(n) ? n.name.text :
  ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) ?
    n.argumentExpression.text : undefined;
function operand(n) {
  if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n))
    return operand(n.expression);
  if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken].includes(n.operatorToken.kind))
    return operand(n.left) ?? operand(n.right);
  const key = named(n);
  return key && timer.test(key) ? key : undefined;
}
const named = (n) => ts.isIdentifier(n) ? n.text : access(n);

export function inspect(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw new Error("Cannot parse " + file);
  const sites = [];
  function add(node, rule, symbol) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    let statement = node;
    while (statement.parent && !ts.isStatement(statement)) statement = statement.parent;
    const signature = createHash("sha256").update(statement.getText(source).replace(/\r\n/g, "\n")).digest("hex").slice(0, 16);
    sites.push({ file, rule, symbol, signature, line });
  }
  function visit(n) {
    const prop = access(n);
    if (raw.has(prop)) add(n, "raw-history", prop);
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const key = n.propertyName ?? n.name;
      if (raw.has(key.text)) add(n, "raw-history", key.text);
    }
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) ||
        ts.isVariableDeclaration(n) || ts.isPropertyAssignment(n)) && producers.has(n.name?.text))
      add(n, "duplicate-producer", n.name.text);
    if (ts.isBinaryExpression(n)) {
      for (const [a, b] of [[n.left, n.right], [n.right, n.left]]) {
        const name = named(a);
        if (arithmetic.has(n.operatorToken.kind)) {
          const key = operand(a);
          if (key && key !== operand(b)) add(n, "timer-arithmetic", key);
        }
        if (comparisons.has(n.operatorToken.kind) && /^spellId$/i.test(name ?? "") && (ts.isStringLiteralLike(b) || ts.isNumericLiteral(b))
            && /^\d+$/.test(b.text))
          add(n, "spell-branch", b.text);
      }
    }
    if (ts.isCaseClause(n) && /^spellId$/i.test(named(n.parent.parent.expression) ?? "") &&
        /^\d+$/.test(n.expression.text ?? "")) add(n, "spell-branch", n.expression.text);
    ts.forEachChild(n, visit);
  }
  visit(source);
  return sites;
}

/** Repository-relative, slash-separated paths from both Git and scan(). */
export function isStateBoundaryFile(file) {
  return roots.some((root) => file.startsWith(root + "/")) &&
    /\.[cm]?[jt]sx?$/.test(file) && !/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(file);
}

// Only the producer, renderer and historical decoder own display notes.
// The optional sentence editor serializes them for the model, not a rule.
const analysisDir = "packages/analysis/src/analysis/";
// Where the action stack leaves a button unproven, one step takes the notes that
// rest on it off the finished card, and the eval's own account of that step
// works the same notes out again. Neither decides anything by what a note says.
const displayOwners = new Set([...["decisionNotes.ts",
  "reviewDecisions.ts", "findingRepair.ts", "accusedButtons.ts"].map(f => analysisDir + f),
  "packages/eval/src/actionStack/policyMenus.ts"]);

export function protocolViolations(file, text) {
  if (!/decisionNotes|legacyDecisionNotes|readyCds|postKick/.test(text)) return [];
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const problems = [];
  const reject = (node, key) => problems.push(
    file + ":" + (src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1) + " display protocol: " + key,
  );
  function visit(n) {
    const name = ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)
      ? n.propertyName ?? n.name : undefined;
    const prop = name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : access(n);
    if (prop === "decisionNotes" && !displayOwners.has(file)) reject(n, prop);
    if (ts.isStringLiteralLike(n) && /(?:^|[/])legacyDecisionNotes(?:[.]\w+)?$/.test(n.text)) reject(n, "legacy decoder");
    // The quality gate audits the serialized presentation itself.
    if (file !== "packages/eval/src/quality/promptQualityCheck.ts" &&
        (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) &&
        ["includes", "split", "match", "startsWith", "endsWith"].includes(prop) &&
        ["postKick", "readyCds"].includes(access(n.expression))) reject(n, access(n.expression));
    ts.forEachChild(n, visit);
  }
  visit(src);
  return problems;
}

export function scanProtocols(root) {
  const problems = [];
  function walk(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const file = dir + "/" + entry.name;
      if (entry.isDirectory()) walk(file);
      else if (/\.[cm]?[jt]sx?$/.test(file) && !/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(file))
        problems.push(...protocolViolations(file, readFileSync(join(root, file), "utf8")));
    }
  }
  for (const pkg of ["analysis", "desktop", "eval"]) walk("packages/" + pkg + "/src");
  return problems;
}

export function scan(root) {
  const sites = [];
  function walk(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const file = dir + "/" + entry.name;
      if (entry.isDirectory()) walk(file);
      else if (isStateBoundaryFile(file))
        sites.push(...inspect(file, readFileSync(join(root, file), "utf8")));
    }
  }
  roots.forEach(walk);
  return sites;
}

export function check(sites, allowed) {
  const remaining = new Map();
  for (const [file, entries] of Object.entries(allowed)) {
    for (const entry of entries) {
      const key = file + " " + entry;
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
  }
  const violations = [];
  for (const {file, rule, symbol, signature, line} of sites) {
    const key = [file, rule, symbol, signature].join(" ");
    if (rule === "duplicate-producer" || !remaining.get(key))
      violations.push(file + ":" + line + " " + rule + " " + symbol + " " + signature);
    else remaining.set(key, remaining.get(key) - 1);
  }
  for (const [key, count] of remaining)
    if (count) violations.push("Remove stale exception: " + key);
  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const sites = scan(root);
  const allowed = JSON.parse(readFileSync(new URL("./state-boundaries.json", import.meta.url), "utf8"));
  const violations = [...check(sites, allowed), ...scanProtocols(root)];
  console.log(sites.length, "guarded state accesses,", violations.length, "violations");
  if (violations.length) {
    console.error(violations.join("\n"));
    process.exitCode = 1;
  }
}
