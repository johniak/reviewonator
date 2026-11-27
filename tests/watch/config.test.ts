// @vitest-environment node

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configPath, readConfig, writeConfig } from "../../src/install/config";
import { parseWatchConfig, repositoryWatch } from "../../src/watch/config";

const rule = (match: object) => ({ repositories: { "a/b": { rules: [{ name: "X", match }] } } });

describe("watch config", () => {
  it("fills group defaults", () => {
    const config = parseWatchConfig(rule({}));

    expect(config).toMatchObject({ pollMinutes: 5, maxConcurrentReviews: 1, readyExpiresHours: 24 });
    expect(config.repositories["a/b"]).toEqual({
      ignore: [],
      rules: [{ name: "X", match: {}, notify: "dialog", doneWhen: "reviewed", autoReview: false, debounceMinutes: 10, openBrowser: false }],
      resurface: { notify: "dialog", doneWhen: "reviewed", autoReview: false, debounceMinutes: 10, openBrowser: false },
    });
  });

  it("rejects an invalid regular expression and names the repository and the rule", () => {
    expect(() => parseWatchConfig(rule({ base: "^(master" }))).toThrow(/a\/b.*"X"|"X".*a\/b/s);
  });

  it("rejects an invalid regular expression in an ignore filter", () => {
    expect(() => parseWatchConfig({ repositories: { "a/b": { ignore: [{ title: "[" }] } } })).toThrow(/a\/b/);
  });

  it("rejects unknown filter fields", () => {
    expect(() => parseWatchConfig(rule({ branch: "main" }))).toThrow(/branch/);
  });

  it("rejects two rules with the same name and names the repository and the rule", () => {
    const config = { repositories: { "a/b": { rules: [{ name: "X", match: {} }, { name: "Y", match: {} }, { name: "X", match: { requested: "me" } }] } } };
    expect(() => parseWatchConfig(config)).toThrow('repository a/b, rule "X", name: another rule is already named "X"');
  });

  it("rejects a rule named after the built-in Worth another look group", () => {
    const config = { repositories: { "a/b": { rules: [{ name: "Worth another look", match: {} }] } } };
    expect(() => parseWatchConfig(config)).toThrow('repository a/b, rule "Worth another look", name: "Worth another look" is the built-in group for reviewed pull requests');
  });

  it("rejects a repository key that is not owner/repo", () => {
    expect(() => parseWatchConfig({ repositories: { repo: {} } })).toThrow(/owner\/repo/);
  });

  it("uses the built-in groups for an unconfigured repository", () => {
    const { rules, resurface } = repositoryWatch(undefined, "a/b");

    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ name: "Awaiting your review", match: { requested: "me-or-team" }, remindEveryMinutes: 60 });
    expect(resurface.remindEveryMinutes).toBe(60);
  });

  it("uses the configured groups for a configured repository", () => {
    const config = parseWatchConfig(rule({}));

    expect(repositoryWatch(config, "a/b").rules[0]!.name).toBe("X");
    expect(repositoryWatch(config, "c/d").rules[0]!.name).toBe("Awaiting your review");
  });

  it("loads a version 1 config and writes it back as version 2", async () => {
    const env = { REVIEWONATOR_CONFIG_DIR: await mkdtemp(join(tmpdir(), "reviewonator-watch-test-")) };
    const v1 = {
      version: 1,
      targets: ["claude"],
      skillRoots: { claude: "/skills" },
      languages: { comments: "English", reviewerNotes: "English" },
    };
    await writeFile(configPath(env), JSON.stringify(v1));

    const loaded = await readConfig(env);
    expect(loaded).toMatchObject({ targets: ["claude"] });
    expect(loaded?.watch).toBeUndefined();
    await writeConfig(loaded!, env);

    expect(JSON.parse(await readFile(configPath(env), "utf8"))).toEqual({ ...v1, version: 2 });
  });

  it("round-trips a watch block with defaults applied", async () => {
    const env = { REVIEWONATOR_CONFIG_DIR: await mkdtemp(join(tmpdir(), "reviewonator-watch-test-")) };
    const base = { version: 2, targets: ["claude"], skillRoots: {}, languages: { comments: "English", reviewerNotes: "English" } };
    await writeFile(configPath(env), JSON.stringify({ ...base, watch: rule({}) }));

    const loaded = await readConfig(env);

    expect(loaded?.watch?.pollMinutes).toBe(5);
    expect(loaded?.watch?.repositories["a/b"]?.rules[0]?.debounceMinutes).toBe(10);
  });

  it("fails to load a config whose watch block is invalid and names the rule", async () => {
    const env = { REVIEWONATOR_CONFIG_DIR: await mkdtemp(join(tmpdir(), "reviewonator-watch-test-")) };
    const base = { version: 2, targets: ["claude"], skillRoots: {}, languages: { comments: "English", reviewerNotes: "English" } };
    await writeFile(configPath(env), JSON.stringify({ ...base, watch: rule({ base: "^(master" }) }));

    await expect(readConfig(env)).rejects.toThrow(/a\/b.*"X"/s);
  });
});
