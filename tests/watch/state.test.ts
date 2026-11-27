// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadWatchState, saveWatchState, type WatchState } from "../../src/watch/state";

let stateDir: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "reviewonator-watch-state-"));
  env = { REVIEWONATOR_STATE_DIR: stateDir };
});

afterEach(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

const state: WatchState = {
  lastCheckAt: "2026-11-27T12:05:00.000Z",
  awakeSince: "2026-11-27T09:00:00.000Z",
  notices: ["Automatic reviews are off."],
  failedChecks: { "acme/gone": 2 },
  repos: {
    "acme/widgets": {
      firstSeen: { 12: { headSha: "abc", at: "2026-11-27T12:00:00.000Z" } },
      lastDialog: { "Awaiting your review": { 12: "2026-11-27T12:00:00.000Z" } },
      autoReviewBaseline: { Automatic: { 12: "abc" } },
    },
  },
};

describe("watch state file", () => {
  it("starts empty when the file is missing", async () => {
    await expect(loadWatchState(env)).resolves.toEqual({ repos: {} });
  });

  it("saves the state privately and loads it back", async () => {
    await saveWatchState(state, env);

    await expect(loadWatchState(env)).resolves.toEqual(state);
    const path = join(stateDir, "watch", "state.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(state);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(stateDir, "watch"))).mode & 0o777).toBe(0o700);
  });

  it("starts empty when the file is broken or hand-edited into another shape", async () => {
    await mkdir(join(stateDir, "watch"), { recursive: true });
    const path = join(stateDir, "watch", "state.json");

    await writeFile(path, "{ not json");
    await expect(loadWatchState(env)).resolves.toEqual({ repos: {} });

    await writeFile(path, JSON.stringify({ repos: { "acme/widgets": { firstSeen: "yesterday" } } }));
    await expect(loadWatchState(env)).resolves.toEqual({ repos: {} });
  });
});
