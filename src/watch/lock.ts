import { readFileSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { uptime } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { liveStateDirectory } from "../server/live-state";

const holderSchema = z.object({ pid: z.number(), startedAt: z.string() });

/** When the machine booted, in milliseconds since the epoch. */
export function bootTime(): number {
  return Date.now() - uptime() * 1000;
}

/**
 * Whether a process recorded with its pid and start time still runs. A process recorded before the boot has ended,
 * whatever runs under that pid now.
 */
export function isRunning(pid: number, startedAt: string, booted: number): boolean {
  if (Date.parse(startedAt) < booted) return false;
  // 0 and negative ids address process groups.
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM is a live process: of another user, or of this user seen from a sandbox that may not signal it.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function watchLockPath(env: NodeJS.ProcessEnv): string {
  return join(liveStateDirectory(env), "watch", "watch.lock");
}

/** Takes the watch lock for this process, or throws while the watcher holding it still runs. */
export async function takeWatchLock(env: NodeJS.ProcessEnv, now: Date, booted: number): Promise<void> {
  const path = watchLockPath(env);
  const mine = `${JSON.stringify({ pid: process.pid, startedAt: now.toISOString() })}\n`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, mine, { flag: "wx", mode: 0o600 });
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const holder = holderOf(await readFile(path, "utf8").catch(() => ""));
  if (holder && holder.pid !== process.pid && isRunning(holder.pid, holder.startedAt, booted)) {
    throw new Error(`Another reviewonator watch is running (pid ${holder.pid}). If it is not, delete ${path}.`);
  }
  // The watcher that held the lock has ended, or left a lock nobody can read.
  await writeFile(path, mine, { mode: 0o600 });
}

/** Removes the lock if this process holds it. Synchronous, so it also runs right before a forced exit. */
export function releaseWatchLock(env: NodeJS.ProcessEnv): void {
  const path = watchLockPath(env);
  try {
    if (holderOf(readFileSync(path, "utf8"))?.pid === process.pid) rmSync(path, { force: true });
  } catch {
    // Already gone.
  }
}

function holderOf(text: string): z.infer<typeof holderSchema> | null {
  try {
    const parsed = holderSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
