// @vitest-environment node

import { execFile, spawn } from "node:child_process";
import { access, chmod, link, lstat, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const fixtureDir = resolve("tests/e2e/fixtures");
const children = new Set<ReturnType<typeof spawn>>();
let root = "";
let executable = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "reviewonator-compiled-"));
  await mkdir(join(root, "bin"));
  executable = join(root, "bin", "reviewonator");
  await run("bun", ["build", "--compile", "--target=bun", "src/cli.ts", "--outfile", executable], { cwd: process.cwd() });
  await writeFile(`${executable}.reviewonator-managed`, "Installed by Reviewonator\n");
}, 120_000);

afterEach(() => {
  for (const child of children) child.kill();
  children.clear();
});

/** Starts a review session with the update check on, and with the host CLIs of `fixtures` first on PATH. */
async function startSession(name: string, url: string, fixtures: string, env: NodeJS.ProcessEnv = {}) {
  const child = spawn(executable, [url, "--review-file", join(fixtures, "review.json"), "--no-open", "--port", "0"], {
    env: {
      ...process.env,
      PATH: `${fixtures}${delimiter}${process.env.PATH}`,
      REVIEWONATOR_NO_UPDATE_CHECK: "",
      REVIEWONATOR_STATE_DIR: join(root, name, "state"),
      REVIEWONATOR_CONFIG_DIR: join(root, name, "config"),
      REVIEWONATOR_CLAUDE_SKILL_DIR: join(root, name, "claude"),
      REVIEWONATOR_CODEX_SKILL_DIR: join(root, name, "codex"),
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let stderr = "";
  const ready = await new Promise<{ baseUrl: string; token: string }>((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`The compiled executable did not start. ${stderr}`)), 15_000);
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/(http:\/\/127\.0\.0\.1:\d+\/)#([\w-]+)/);
      if (match) {
        clearTimeout(timer);
        resolveReady({ baseUrl: match[1], token: match[2] });
      }
    });
  });
  return async (path: string) => await (await fetch(new URL(path, ready.baseUrl), {
    headers: { authorization: `Bearer ${ready.token}` },
  })).json();
}

describe("compiled executable installed by the install script", () => {
  it("offers an update found through gh", async () => {
    const get = await startSession("github", "https://github.com/acme/widgets/pull/42", fixtureDir);

    expect((await get("/api/update-notice")).notice).toMatchObject({
      latest: "99.0.0",
      releaseUrl: "https://github.com/johniak/reviewonator/releases/tag/v99.0.0",
    });
  }, 30_000);

  it("reviews a GitLab merge request with a GitHub CLI that does not work, asking it only for the latest release", async () => {
    const ghCalls = join(root, "gitlab-gh-calls");
    const get = await startSession("gitlab", "https://gitlab.com/acme/platform/widgets/-/merge_requests/42", join(fixtureDir, "gitlab"), {
      REVIEWONATOR_TEST_GH_CALLS: ghCalls,
    });

    expect(await get("/api/update-notice")).toEqual({ notice: null });
    expect(await get("/api/session")).toMatchObject({ host: "GitLab", pullRequest: { number: 42 } });
    expect(await readFile(ghCalls, "utf8")).toBe("api repos/johniak/reviewonator/releases/latest --jq .tag_name\n");
  }, 30_000);
});

describe("compiled executable installed with Homebrew", () => {
  it("setup removes the executable the install script left on PATH and keeps Homebrew's own link", async () => {
    const cellar = join(root, "homebrew", "Cellar", "reviewonator", "0.0.0", "bin");
    const homebrewBin = join(root, "homebrew", "bin");
    const scriptBin = join(root, "script-bin");
    await mkdir(cellar, { recursive: true });
    await mkdir(homebrewBin);
    await mkdir(scriptBin);
    await link(executable, join(cellar, "reviewonator"));
    // As Homebrew links it: <prefix>/bin/reviewonator -> ../Cellar/reviewonator/<version>/bin/reviewonator
    await symlink(join("..", "Cellar", "reviewonator", "0.0.0", "bin", "reviewonator"), join(homebrewBin, "reviewonator"));
    await writeFile(join(scriptBin, "reviewonator"), "#!/bin/sh\nprintf 'Reviewonator 0.8.0\\n'\n");
    await chmod(join(scriptBin, "reviewonator"), 0o755);
    await writeFile(join(scriptBin, "reviewonator.reviewonator-managed"), "Installed by Reviewonator\n");

    const { stdout } = await run(join(homebrewBin, "reviewonator"), [
      "setup", "--targets", "claude", "--comment-language", "English", "--reviewer-language", "English",
    ], {
      env: {
        PATH: [homebrewBin, scriptBin, "/usr/bin", "/bin"].join(delimiter),
        HOME: root,
        REVIEWONATOR_BIN_DIR: join(root, "no-default-bin"),
        REVIEWONATOR_CONFIG_DIR: join(root, "homebrew-config"),
        REVIEWONATOR_CLAUDE_SKILL_DIR: join(root, "homebrew-claude"),
        REVIEWONATOR_CODEX_SKILL_DIR: join(root, "homebrew-codex"),
        REVIEWONATOR_STATE_DIR: join(root, "homebrew-state"),
      },
    });

    expect(stdout).toContain(
      `Removed the Reviewonator executable installed by the install script: ${join(scriptBin, "reviewonator")}`,
    );
    await expect(access(join(scriptBin, "reviewonator"))).rejects.toThrow();
    await expect(access(join(scriptBin, "reviewonator.reviewonator-managed"))).rejects.toThrow();
    expect((await lstat(join(homebrewBin, "reviewonator"))).isSymbolicLink()).toBe(true);
    expect(stdout).not.toContain(join(homebrewBin, "reviewonator"));
  }, 30_000);
});
