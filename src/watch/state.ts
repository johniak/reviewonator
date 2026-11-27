import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { liveStateDirectory } from "../server/live-state";

export type RepositoryWatchState = {
  /** Pull request number → its head and when the watcher first saw that head, for the debounce. */
  firstSeen: Record<string, { headSha: string; at: string }>;
  /** Group name → pull request number → when its dialog was last shown. */
  lastDialog: Record<string, Record<string, string>>;
  /** Group name → pull request number → the head open when the group was first checked with automatic reviews. */
  autoReviewBaseline: Record<string, Record<string, string>>;
};

export type WatchState = {
  /** When the previous check ran. */
  lastCheckAt?: string;
  /** When the watcher last woke from a gap longer than two checks, such as a sleeping laptop. */
  awakeSince?: string;
  /** The notices the watcher last reported, so a restarted watcher does not report them again. */
  notices?: string[];
  /** Why osascript could not show the last dialog; reported with the notices until a new session forgets it. */
  dialogProblem?: string;
  /** Repository → how many checks in a row could not read it. */
  failedChecks?: Record<string, number>;
  repos: Record<string, RepositoryWatchState>;
};

const timesByNumber = z.record(z.string(), z.string());

const watchStateSchema: z.ZodType<WatchState> = z.object({
  lastCheckAt: z.string().optional(),
  awakeSince: z.string().optional(),
  notices: z.array(z.string()).optional(),
  dialogProblem: z.string().optional(),
  failedChecks: z.record(z.string(), z.number().int().nonnegative()).optional(),
  repos: z.record(z.string(), z.object({
    firstSeen: z.record(z.string(), z.object({ headSha: z.string(), at: z.string() })),
    lastDialog: z.record(z.string(), timesByNumber),
    autoReviewBaseline: z.record(z.string(), timesByNumber),
  })),
});

function watchDirectory(env: NodeJS.ProcessEnv): string {
  return join(liveStateDirectory(env), "watch");
}

/** A missing or unreadable file is an empty state, which also restarts the first check, so nothing open is reviewed. */
export async function loadWatchState(env: NodeJS.ProcessEnv = process.env): Promise<WatchState> {
  try {
    const parsed = watchStateSchema.safeParse(JSON.parse(await readFile(join(watchDirectory(env), "state.json"), "utf8")));
    if (parsed.success) return parsed.data;
  } catch {
    // Missing, half-written, or not JSON.
  }
  return { repos: {} };
}

export async function saveWatchState(state: WatchState, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const directory = watchDirectory(env);
  const destination = join(directory, "state.json");
  const temporary = `${destination}.${process.pid}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, destination);
}
