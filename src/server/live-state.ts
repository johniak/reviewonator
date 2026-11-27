import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionResult } from "./session";

export type LiveSessionState = {
  prUrl: string;
  baseUrl: string;
  token: string;
  pid: number;
  startedAt: string;
  /** Started with `--watched` by the agent of an automatic review; the watcher follows only such sessions. */
  watched?: boolean;
  result?: Exclude<SessionResult, { status: "revision_requested" }>;
};

export function liveStateDirectory(env: NodeJS.ProcessEnv = process.env): string {
  if (env.REVIEWONATOR_STATE_DIR) return env.REVIEWONATOR_STATE_DIR;
  return join(env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "reviewonator");
}

/** The file name stem shared by everything saved per pull request. */
export function liveStateKey(prUrl: string): string {
  return createHash("sha256").update(normalizePrUrl(prUrl)).digest("hex").slice(0, 24);
}

export function liveStatePath(prUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(liveStateDirectory(env), `${liveStateKey(prUrl)}.json`);
}

export async function writeLiveState(
  state: LiveSessionState,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const directory = liveStateDirectory(env);
  const destination = liveStatePath(state.prUrl, env);
  const temporary = `${destination}.${process.pid}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  await writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, destination);
}

export async function readLiveState(
  prUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LiveSessionState> {
  const path = liveStatePath(prUrl, env);
  try {
    const state = JSON.parse(await readFile(path, "utf8")) as LiveSessionState;
    if (normalizePrUrl(state.prUrl) !== normalizePrUrl(prUrl)) {
      throw new Error("The saved live session belongs to a different pull request.");
    }
    return state;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(`No live Reviewonator session was found for ${prUrl}.`);
    }
    throw error;
  }
}

function normalizePrUrl(prUrl: string): string {
  return new URL(prUrl).href.replace(/\/$/, "");
}

export async function removeLiveState(
  prUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  await rm(liveStatePath(prUrl, env), { force: true });
}

/** Returns a live session whose server still answers, so an update never swaps the binary under it. */
export async function findActiveLiveSession(
  env: NodeJS.ProcessEnv = process.env,
): Promise<LiveSessionState | null> {
  const directory = liveStateDirectory(env);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return null;
  }
  for (const name of names.filter((entry) => /^[0-9a-f]{24}\.json$/.test(entry))) {
    let state: LiveSessionState;
    try {
      state = JSON.parse(await readFile(join(directory, name), "utf8")) as LiveSessionState;
    } catch {
      continue;
    }
    if (state.result || typeof state.baseUrl !== "string") continue;
    try {
      const response = await fetch(new URL("/health", state.baseUrl), { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return state;
    } catch {
      // An unreachable server means the saved session is stale.
    }
  }
  return null;
}
