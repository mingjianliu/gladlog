// Read-only checkout diagnostics. No model calls, network, queue or git writes.
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statfsSync,
  statSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const isFile = (file) => !!statSync(file, { throwIfNoEntry: false })?.isFile();
const read = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

function skillNames(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
}

// Project convention: literal name and a single-line description in frontmatter.
// This checks the route the agent will read. Use each client to check actual discovery.
export function checkRoutes(repo) {
  const skills = join(repo, ".claude/skills");
  const commands = join(repo, ".claude/commands");
  const codex = join(repo, ".agents/skills");
  const errors = [];
  const routes = new Map();
  function checkHeader(file, name) {
    if (!isFile(file)) {
      errors.push("Missing entry file: " + file);
      return "";
    }
    const body = read(file);
    const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(body)?.[1] ?? "";
    if (
      !/^description: +\S/m.test(header) ||
      (name && /^name: +(\S+) *$/m.exec(header)?.[1] !== name)
    ) {
      errors.push("Invalid frontmatter: " + file);
    }
    return body;
  }
  for (const name of skillNames(skills)) {
    const file = join(skills, name, "SKILL.md");
    checkHeader(file, name);
    routes.set(name, file);
  }
  const skillCount = routes.size;
  for (const filename of readdirSync(commands).filter((x) => x.endsWith(".md"))) {
    const name = filename.slice(0, -3);
    if (routes.has(name)) errors.push("Ambiguous Claude entry: " + name);
    const body = checkHeader(join(commands, filename));
    const target = body.match(/\bdocs\/commands\/[\w-]+\.md\b/g) ?? [];
    if (target.length !== 1 || !isFile(join(repo, target[0]))) {
      errors.push("Missing or ambiguous command target: " + name);
      continue;
    }
    routes.set(name, join(repo, target[0]));
  }
  const adapters = new Set(skillNames(codex));
  for (const [name, target] of routes) {
    if (!adapters.delete(name) || !isFile(join(codex, name, "SKILL.md"))) {
      errors.push("Missing Codex adapter: " + name);
      continue;
    }
    const file = join(codex, name, "SKILL.md");
    const body = checkHeader(file, name);
    const links = [...body.matchAll(/\[the shared workflow\]\(([^)]+)\)/g)];
    if (links.length !== 1 || resolve(dirname(file), links[0][1]) !== target) {
      errors.push("Wrong shared workflow: " + name);
    }
  }
  for (const name of adapters) errors.push("Unpaired Codex adapter: " + name);
  if (routes.size === 0) errors.push("Empty workflow catalog");
  return {
    skills: skillCount,
    commands: routes.size - skillCount,
    names: [...routes.keys()].sort(),
    errors,
  };
}

export function toolNames(tool, platform = process.platform, pathExt = process.env.PATHEXT) {
  if (platform !== "win32") return [tool];
  return (pathExt || ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean)
    .map((ext) => tool + ext);
}

function installed(tool) {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => {
    if (!dir) return false;
    return toolNames(tool).some((name) => {
      try {
        const file = join(dir, name);
        accessSync(file, constants.X_OK);
        return statSync(file).isFile();
      } catch {
        return false;
      }
    });
  });
}

function checkout() {
  const git = (...args) =>
    execFileSync("git", ["--no-optional-locks", ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 15000,
    }).trimEnd();
  const disk = statfsSync(root);
  return {
    observedUTC: new Date().toISOString(),
    root: git("rev-parse", "--show-toplevel"),
    branch: git("branch", "--show-current") || "(detached)",
    head: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain=v1", "--untracked-files=normal").length > 0,
    availableGiB: Math.floor(((disk.bavail * disk.bsize) / 2 ** 30) * 10) / 10,
    onPath: Object.fromEntries(
      ["claude", "codex", "agy", "node", "npm", "python3", "git", "ssh"].map((name) => [
        name,
        installed(name),
      ]),
    ),
    codegraphIndex: !!statSync(join(root, ".codegraph"), { throwIfNoEntry: false })?.isDirectory(),
  };
}

// Node resolves the module path even when argv retains a symlink such as /tmp.
const main =
  import.meta.main ??
  (process.argv[1] &&
    existsSync(process.argv[1]) &&
    realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)));
if (main) {
  const [, , action, ...args] = process.argv;
  if (!args.length && action === "check") {
    const result = checkRoutes(root);
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length) process.exitCode = 1;
  } else if (!args.length && action === "status") {
    console.log(JSON.stringify(checkout(), null, 2));
  } else {
    console.error("Usage: node scripts/agent-workflows.mjs check|status");
    process.exitCode = 2;
  }
}
