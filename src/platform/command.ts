export type CommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

/**
 * `signal` kills the command; `inheritOutput` connects it to the terminal, input included, and returns empty output;
 * `env` changes the environment the command inherits: a string sets a variable, `undefined` takes it away;
 * `cwd` is the directory the command starts in, instead of this process's own.
 */
export type RunOptions = {
  signal?: AbortSignal;
  inheritOutput?: boolean;
  env?: Record<string, string | undefined>;
  cwd?: string;
};

export interface CommandRunner {
  run(command: string, args: string[], input?: string, options?: RunOptions): Promise<CommandResult>;
}

function changedEnvironment(changes: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries({ ...Bun.env, ...changes }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

export class BunCommandRunner implements CommandRunner {
  async run(command: string, args: string[], input?: string, options: RunOptions = {}): Promise<CommandResult> {
    const output = options.inheritOutput ? "inherit" : "pipe";
    const process = Bun.spawn([command, ...args], {
      stdin: input !== undefined ? new Blob([input]) : options.inheritOutput ? "inherit" : "ignore",
      stdout: output,
      stderr: output,
      signal: options.signal,
      ...(options.env ? { env: changedEnvironment(options.env) } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      process.stdout ? new Response(process.stdout).text() : "",
      process.stderr ? new Response(process.stderr).text() : "",
      process.exited,
    ]);
    return { stdout, stderr, exitCode };
  }
}

export async function openBrowser(url: string, runner: CommandRunner): Promise<void> {
  const platform = process.platform;
  const [command, args] = platform === "darwin"
    ? ["open", [url]]
    : platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  const result = await runner.run(command, args);
  if (result.exitCode !== 0) {
    throw new Error(`Could not open the browser: ${result.stderr.trim()}`);
  }
}
