import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { UnsupportedByHostError, type HostReader } from "./review-host";

const usage = `Usage:
  reviewonator pr view <PR_URL>
  reviewonator pr diff <PR_URL>
  reviewonator pr discussion <PR_URL>
  reviewonator pr checks <PR_URL>
  reviewonator pr file <PR_URL> <PATH> [--base]
  reviewonator pr clone <PR_URL> <DIRECTORY>
  reviewonator issue view <ISSUE_URL>`;

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

type ReadFlags = { base?: boolean };

type OptionalRead = "loadIssue" | "loadChecks" | "loadFile" | "clonePullRequest";

type ReadCommand = {
  /** How many arguments follow the URL. */
  arguments?: number;
  /** The optional host method behind the command. A host without it answers `unsupported`. */
  needs?: OptionalRead;
  acceptsBase?: boolean;
  /** Checks and normalizes the arguments before the host is asked for anything. */
  prepare?(rest: string[]): string[];
  run(host: HostReader, url: string, rest: string[], flags: ReadFlags): Promise<string>;
};

const commands: Record<string, ReadCommand> = {
  "pr view": {
    run: async (host, url) => json({ host: host.name, ...await host.loadOverview(url), unsupported: unsupportedCommands(host) }),
  },
  "pr diff": { run: (host, url) => host.loadPatch(url) },
  "pr discussion": { run: async (host, url) => json(await host.loadDiscussion(url)) },
  "pr checks": { needs: "loadChecks", run: async (host, url) => json(await host.loadChecks!(url)) },
  "pr file": {
    arguments: 1,
    needs: "loadFile",
    acceptsBase: true,
    run: (host, url, [path], flags) => host.loadFile!(url, path, flags.base ? "base" : "head"),
  },
  "pr clone": {
    arguments: 1,
    needs: "clonePullRequest",
    // Reviewonator never replaces or deletes a path it was given, so the clone gets a directory of its own.
    prepare: ([directory]) => {
      const target = resolve(directory);
      if (existsSync(target)) throw new Error(`${target} already exists. Name a directory that does not exist yet.`);
      return [target];
    },
    run: async (host, url, [directory]) => json(await host.clonePullRequest!(url, directory)),
  },
  "issue view": { needs: "loadIssue", run: async (host, url) => json(await host.loadIssue!(url)) },
};

/** The commands this host leaves out. One it supports can still answer `unsupported` for a single pull request. */
function unsupportedCommands(host: HostReader): string[] {
  return Object.entries(commands).flatMap(([name, command]) => command.needs && !host[command.needs] ? [name] : []);
}

const unsupported = (command: string, host: string, message: string) =>
  json({ status: "unsupported", command, host, message });

type ReadCommandDependencies = {
  hostFor: (url: string) => HostReader;
  write: (text: string) => void;
};

/**
 * Runs a `pr` or `issue` command: what the review agent gets from the host, in the same shape for every host.
 * None of them writes to the host, and only `pr clone` writes on this machine, into the directory it is given.
 * A command the host cannot serve prints `{"status":"unsupported"}` and succeeds, so the agent goes on without it.
 */
export async function runReadCommand(
  positionals: string[],
  flags: ReadFlags,
  { hostFor, write }: ReadCommandDependencies,
): Promise<void> {
  const [group, action, url, ...rest] = positionals;
  const name = `${group} ${action}`;
  const command = commands[name];
  if (!command || !url || rest.length !== (command.arguments ?? 0) || (flags.base && !command.acceptsBase)) {
    throw new Error(usage);
  }
  const host = hostFor(url);
  if (command.needs && !host[command.needs]) {
    write(unsupported(name, host.name, `${host.name} cannot serve "reviewonator ${name}".`));
    return;
  }
  const prepared = command.prepare?.(rest) ?? rest;
  await host.verifyPrerequisites();
  try {
    write(await command.run(host, url, prepared, flags));
  } catch (error) {
    if (!(error instanceof UnsupportedByHostError)) throw error;
    write(unsupported(name, error.host, error.message));
  }
}
