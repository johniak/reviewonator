// @vitest-environment node
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addAllowRules, missingAllowRules, requiredAllowRules } from "../../src/watch/permissions";

describe("requiredAllowRules", () => {
  it("writes home-relative paths with ~", () => {
    const rules = requiredAllowRules({ stateDir: "/Users/a/.local/state/reviewonator", workingDirectories: ["/Users/a/code/r"], home: "/Users/a" });
    expect(rules).toContain("Read(~/.local/state/reviewonator/**)");
    expect(rules).toContain("Edit(~/.local/state/reviewonator/**)");
    expect(rules).toContain("Read(~/code/r/**)");
    expect(rules).toContain("Bash(gh pr diff:*)");
    expect(rules).toContain("Bash(reviewonator watch report:*)");
  });

  it("writes other absolute paths with //", () => {
    const rules = requiredAllowRules({ stateDir: "/var/state/rr", workingDirectories: ["/srv/r"], home: "/Users/a" });
    expect(rules).toContain("Read(//var/state/rr/**)");
    expect(rules).toContain("Edit(//var/state/rr/**)");
    expect(rules).toContain("Read(//srv/r/**)");
  });

  it("never allows all of gh or a permission mode", () => {
    const rules = requiredAllowRules({ stateDir: "/s", workingDirectories: [], home: "/h" });
    expect(rules).not.toContain("Bash(gh:*)");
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
});
