import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { liveStateDirectory, liveStateKey } from "../server/live-state";

export type ReviewRecordStatus = "queued" | "started" | "ready" | "failed" | "finished" | "cancelled";

export type ReviewRecord = {
  prUrl: string;
  repo: string;
  number: number;
  headSha: string;
  status: ReviewRecordStatus;
  openBrowser: boolean;
  mode: "full" | "early";
  queuedAt: string;
  startedAt?: string;
  readyAt?: string;
  failure?: string;
  failureShown?: boolean;
  newerHeadNotified?: string;
};

function recordsDirectory(env: NodeJS.ProcessEnv): string {
  return join(liveStateDirectory(env), "watch", "reviews");
}

export async function readReviewRecord(prUrl: string, env: NodeJS.ProcessEnv = process.env): Promise<ReviewRecord | null> {
  try {
    return JSON.parse(await readFile(join(recordsDirectory(env), `${liveStateKey(prUrl)}.json`), "utf8")) as ReviewRecord;
  } catch {
    // A missing, half-written or hand-edited record means "no review status", never a failed inbox.
    return null;
  }
}

export async function writeReviewRecord(record: ReviewRecord, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const directory = recordsDirectory(env);
  const destination = join(directory, `${liveStateKey(record.prUrl)}.json`);
  const temporary = `${destination}.${process.pid}.tmp`;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, destination);
}

export async function listReviewRecords(env: NodeJS.ProcessEnv = process.env): Promise<ReviewRecord[]> {
  const directory = recordsDirectory(env);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const records: ReviewRecord[] = [];
  for (const name of names.filter((entry) => /^[0-9a-f]{24}\.json$/.test(entry))) {
    try {
      records.push(JSON.parse(await readFile(join(directory, name), "utf8")) as ReviewRecord);
    } catch {
      // A half-written or hand-edited file is skipped rather than hiding every other record.
    }
  }
  return records;
}
