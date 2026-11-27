import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { liveStateDirectory } from "../server/live-state";

/** Whether a process with this id exists; a process of another user counts. */
export function isAlive(pid: number): boolean {
  // 0 and negative ids address process groups, which always "exist".
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Takes `watch/watch.lock` for this process, or throws while the watcher holding it is alive. Returns its release. */
export async function takeWatchLock(env: NodeJS.ProcessEnv): Promise<() => Promise<void>> {
  const directory = join(liveStateDirectory(env), "watch");
  const path = join(directory, "watch.lock");
  const mine = `${process.pid}\n`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, mine, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const holder = Number.parseInt(await readFile(path, "utf8").catch(() => ""), 10);
    if (holder !== process.pid && isAlive(holder)) throw new Error(`Another reviewonator watch is running (pid ${holder}).`);
    // The watcher that held the lock has ended.
    await writeFile(path, mine, { mode: 0o600 });
  }
  return async () => {
    // A lock another watcher took over is theirs.
    if ((await readFile(path, "utf8").catch(() => "")) === mine) await rm(path, { force: true });
  };
}
