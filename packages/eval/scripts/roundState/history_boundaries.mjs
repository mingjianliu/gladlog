// Compare each landed commit to its own parent. The hypothetical inventory
// comes from the other side of that change, never today's exception file.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { check, inspect, isStateBoundaryFile } from "../../../../scripts/check-state-boundaries.mjs";

const git = (args, lines) => execFileSync("git", args, {
  input: lines.join("\n") + "\n", maxBuffer: 64 * 1024 * 1024,
});

function capture(ids) {
  const parts = git(["diff-tree", "--stdin", "--raw", "-r", "--no-renames", "-z"], ids)
    .toString().split("\0");
  const changes = new Map();
  let current;
  for (let i = 0; i < parts.length - 1; i++) {
    const row = parts[i];
    if (!row.startsWith(":")) {
      if (changes.has(row)) throw Error("Duplicate commit " + row);
      current = [];
      changes.set(row, current);
      continue;
    }
    const file = parts[++i];
    if (!isStateBoundaryFile(file)) continue;
    const [, , before, after] = row.split(" ");
    current.push({ file, before, after });
  }
  if (changes.size !== ids.length || ids.some((id) => !changes.has(id)))
    throw Error("Missing or unexpected commits in git diff-tree");
  return changes;
}

function blobs(changes) {
  const ids = [...new Set([...changes.values()].flat().flatMap((r) => [r.before, r.after]))]
    .filter((id) => !/^0+$/.test(id));
  const contents = new Map();
  for (let i = 0; i < ids.length; i += 32) {
    const batch = ids.slice(i, i + 32);
    const buf = git(["cat-file", "--batch"], batch);
    let offset = 0;
    for (const id of batch) {
      const end = buf.indexOf(10, offset);
      const [sha, type, length] = buf.toString("utf8", offset, end).split(" ");
      if (sha !== id || type !== "blob" || !/^\d+$/.test(length))
        throw Error("Unexpected object " + id);
      offset = end + 1;
      contents.set(id, buf.toString("utf8", offset, offset + Number(length)));
      offset += Number(length) + 1;
    }
    if (offset !== buf.length) throw Error("Unexpected blob length");
  }
  return contents;
}

const key = (site) => site.rule + " " + site.symbol;
const signature = (site) => key(site) + " " + site.signature;

function excess(sites, other, identity) {
  const remaining = new Map();
  for (const site of other) {
    const id = identity(site);
    remaining.set(id, (remaining.get(id) ?? 0) + 1);
  }
  return sites.filter((site) => {
    const id = identity(site);
    if (!remaining.get(id)) return true;
    remaining.set(id, remaining.get(id) - 1);
    return false;
  });
}

export function compareFile(file, before, after) {
  const previous = inspect(file, before);
  const fixed = inspect(file, after);
  const priorStatements = excess(previous, fixed, signature);
  const fixedStatements = excess(fixed, previous, signature);
  return {
    // With the fixed implementation as the reference, which reads would
    // reappear if this file went back? Changes in counts and statement
    // signatures have different implications and are reported separately.
    restored: excess(priorStatements, fixedStatements, key),
    removed: excess(fixedStatements, priorStatements, key),
    priorStatements,
    fixedStatements,
    reverseViolations: check(previous, { [file]: fixed.map(signature) }),
    baselineViolations: check(fixed, { [file]: fixed.map(signature) }),
  };
}

export function audit(tickets) {
  const entries = Object.entries(tickets).filter(([, v]) => v.state === "published");
  const ids = entries.flatMap(([, v]) => v.landed);
  if (!ids.length || ids.some((id) => !/^[a-f0-9]{40}$/.test(id)) || new Set(ids).size !== ids.length)
    throw Error("Missing, malformed or shared commit identities");
  const changes = capture(ids);
  const contents = blobs(changes);
  const result = {};
  for (const [ticket, entry] of entries) {
    result[ticket] = entry.landed.flatMap((sha) => changes.get(sha).map(({ file, before, after }) => ({
      sha, file, before, after,
      ...compareFile(file, contents.get(before) ?? "", contents.get(after) ?? ""),
    })));
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , input, output] = process.argv;
  if (!output) throw Error("Expected impacts.json and output path");
  const result = audit(JSON.parse(readFileSync(input, "utf8")));
  writeFileSync(output, JSON.stringify(result, null, 2) + "\n", {mode: 0o600});
  const rows = Object.values(result);
  console.log(rows.length, "published tickets,", rows.flat().length, "file revisions");
}
