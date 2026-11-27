// @vitest-environment node
import { chmod, lstat, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addAllowRules, missingAllowRules, requiredAllowRules } from "../../src/watch/permissions";

describe("requiredAllowRules", () => {
  it("writes home-relative paths with ~", () => {
    const rules = requiredAllowRules({ stateDir: "/Users/a/.local/state/reviewonator", workingDirectories: ["/Users/a/code/r"], home: "/Users/a" });
    expect(rules).toContain("Read(~/.local/state/reviewonator/watch/clones/**)");
    expect(rules).toContain("Read(~/.local/state/reviewonator/watch/work/**)");
    expect(rules).toContain("Edit(~/.local/state/reviewonator/watch/work/**)");
    expect(rules).toContain("Write(~/.local/state/reviewonator/watch/work/**)");
    expect(rules).toContain("Read(~/code/r/**)");
    expect(rules).toContain("Bash(gh pr diff:*)");
    expect(rules).toContain("Bash(reviewonator watch report:*)");
  });

  it("writes other absolute paths with //", () => {
    const rules = requiredAllowRules({ stateDir: "/var/state/rr", workingDirectories: ["/srv/r"], home: "/Users/a" });
    expect(rules).toContain("Read(//var/state/rr/watch/clones/**)");
    expect(rules).toContain("Edit(//var/state/rr/watch/work/**)");
    expect(rules).toContain("Read(//srv/r/**)");
  });

  it("lets a review agent change files only in its work directory", () => {
    const rules = requiredAllowRules({ stateDir: "/Users/a/.local/state/reviewonator", workingDirectories: ["/Users/a/code/r"], home: "/Users/a" });
    const writes = rules.filter((rule) => /^(Edit|Write)\(/.test(rule));
    expect(writes).toEqual(["Edit(~/.local/state/reviewonator/watch/work/**)", "Write(~/.local/state/reviewonator/watch/work/**)"]);
    // The base clone and the state directory itself hold git configuration and live sessions, so they are never writable.
    expect(rules).not.toContain("Edit(~/.local/state/reviewonator/**)");
    expect(rules).not.toContain("Read(~/.local/state/reviewonator/**)");
  });

  it("never allows git, all of gh, or a permission mode", () => {
    const rules = requiredAllowRules({ stateDir: "/s", workingDirectories: [], home: "/h" });
    expect(rules).not.toContain("Bash(gh:*)");
    // git -C <dir> -c alias.x='!cmd' x runs any command, so the watcher prepares the clone itself.
    expect(rules.filter((rule) => /^Bash\(git\b/.test(rule))).toEqual([]);
    expect(rules.join("\n")).not.toMatch(/bypassPermissions|acceptEdits|defaultMode|dontAsk|plan/);
  });
});

async function settings(content?: string) {
  const dir = await mkdtemp(join(tmpdir(), "rr-perm-"));
  const path = join(dir, "nested", "settings.json");
  if (content !== undefined) {
    await writeFile(join(dir, "s.json"), content);
    return { env: { REVIEWONATOR_CLAUDE_SETTINGS: join(dir, "s.json") }, path: join(dir, "s.json") };
  }
  return { env: { REVIEWONATOR_CLAUDE_SETTINGS: path }, path };
}

describe("missingAllowRules", () => {
  it("returns every rule when the file is missing", async () => {
    const { env } = await settings();
    expect(await missingAllowRules(["A", "B"], env)).toEqual(["A", "B"]);
  });

  it("returns only what is absent", async () => {
    const { env } = await settings(JSON.stringify({ permissions: { allow: ["A"] } }));
    expect(await missingAllowRules(["A", "B"], env)).toEqual(["B"]);
  });
});

describe("addAllowRules", () => {
  it("creates the file and its directory", async () => {
    const { env, path } = await settings();
    await addAllowRules(["A"], env);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ permissions: { allow: ["A"] } });
  });

  it("keeps other keys and rules and does not duplicate", async () => {
    const { env, path } = await settings(JSON.stringify({ theme: "dark", permissions: { allow: ["A"], deny: ["D"] } }));
    await addAllowRules(["A", "B"], env);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ theme: "dark", permissions: { allow: ["A", "B"], deny: ["D"] } });
  });

  it("refuses to overwrite an unparsable file", async () => {
    const { env, path } = await settings("{ not json");
    await expect(addAllowRules(["A"], env)).rejects.toThrow(/settings/i);
    expect(await readFile(path, "utf8")).toBe("{ not json");
  });

  it("keeps the file mode", async () => {
    const { env, path } = await settings("{}");
    await chmod(path, 0o600);
    await addAllowRules(["A"], env);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("writes through a symlink and leaves it a symlink", async () => {
    const { path: target } = await settings("{}");
    const link = `${target}.link`;
    await symlink(target, link);
    await addAllowRules(["A"], { REVIEWONATOR_CLAUDE_SETTINGS: link });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ permissions: { allow: ["A"] } });
  });
});
