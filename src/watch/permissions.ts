import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const COMMAND_RULES = [
  "Bash(gh --version:*)",
  "Bash(gh auth status:*)",
  "Bash(gh pr view:*)",
  "Bash(gh pr diff:*)",
  "Bash(gh pr checks:*)",
  "Bash(gh issue view:*)",
  "Bash(gh api:*)",
  "Bash(reviewonator --help:*)",
  "Bash(reviewonator https:*)",
  "Bash(reviewonator wait:*)",
  "Bash(reviewonator respond:*)",
  "Bash(reviewonator deliver:*)",
  "Bash(reviewonator watch report:*)",
];

/** Claude Code path syntax: `~/…` under the home directory, `//…` for any other absolute path. */
function pathPattern(path: string, home: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const prefix = home.replace(/\/+$/, "");
  if (trimmed === prefix) return "~/**";
  if (trimmed.startsWith(`${prefix}/`)) return `~/${trimmed.slice(prefix.length + 1)}/**`;
  return `/${trimmed}/**`;
}

/**
 * The rules a background review agent needs. It reads the repository from the context directory and writes only in its
 * work directory; the watcher prepares the clone itself, so no git rule is needed (`git -C` runs any command).
 */
export function requiredAllowRules(input: { stateDir: string; workingDirectories: string[]; home: string }): string[] {
  const clones = pathPattern(join(input.stateDir, "watch", "clones"), input.home);
  const work = pathPattern(join(input.stateDir, "watch", "work"), input.home);
  const rules = [
    ...COMMAND_RULES,
    `Read(${clones})`,
    ...input.workingDirectories.map((directory) => `Read(${pathPattern(directory, input.home)})`),
    `Read(${work})`,
    `Edit(${work})`,
    `Write(${work})`,
  ];
  return [...new Set(rules)];
}

const settingsPath = (env: NodeJS.ProcessEnv) => env.REVIEWONATOR_CLAUDE_SETTINGS ?? join(homedir(), ".claude", "settings.json");

async function readSettings(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // reported below
  }
  throw new Error(`Claude Code settings file ${path} is not valid JSON, so it was left unchanged. Fix it and try again.`);
}

function allowList(settings: Record<string, unknown>): string[] {
  const allow = (settings.permissions as { allow?: unknown } | undefined)?.allow;
  return Array.isArray(allow) ? allow.filter((rule): rule is string => typeof rule === "string") : [];
}

export async function missingAllowRules(required: string[], env: NodeJS.ProcessEnv): Promise<string[]> {
  const present = new Set(allowList(await readSettings(settingsPath(env))));
  return required.filter((rule) => !present.has(rule));
}

export async function addAllowRules(rules: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const path = await realpath(settingsPath(env)).catch(() => settingsPath(env));
  const mode = await stat(path).then((info) => info.mode & 0o777, () => 0o600);
  const settings = await readSettings(path);
  const permissions = (typeof settings.permissions === "object" && settings.permissions !== null ? settings.permissions : {}) as Record<string, unknown>;
  const allow = [...new Set([...allowList(settings), ...rules])];
  const next = { ...settings, permissions: { ...permissions, allow } };
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode });
  await chmod(temporary, mode);
  await rename(temporary, path);
}
