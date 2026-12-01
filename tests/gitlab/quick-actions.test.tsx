import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { neutralizeQuickActions } from "../../src/gitlab/quick-actions";
import { MarkdownText } from "../../web/components/MarkdownText";

// GitLab's own pattern from lib/gitlab/quick_actions/extractor.rb, with a few of its command names.
// Ruby's `^` matches at the start of every line, like the `m` flag here.
const gitLabRuns = (text: string) =>
  /^\/(?:merge|approve|close|label|todo|draft|request_changes|submit_review|shrug|rr)(?:[ ][^\n]*)?(?:\s*\n|$)/im
    .test(text.replaceAll("\r", ""));

const codeBlocks = (text: string) => {
  const { container, unmount } = render(createElement(MarkdownText, null, text));
  const blocks = [...container.querySelectorAll("pre")].map((block) => block.textContent);
  unmount();
  return blocks;
};

const visibleText = (text: string) => {
  const { container, unmount } = render(createElement(MarkdownText, null, text));
  const shown = container.textContent;
  unmount();
  return shown;
};

describe("neutralizeQuickActions", () => {
  it("keeps a command outside code from running, without changing what the reader sees", () => {
    const text = "Please do not merge yet.\n/merge\n/label ~bug\n/APPROVE\n\nThanks.";

    const safe = neutralizeQuickActions(text);

    expect(gitLabRuns(text)).toBe(true);
    expect(gitLabRuns(safe)).toBe(false);
    expect(safe).toBe("Please do not merge yet.\n\\/merge\n\\/label ~bug\n\\/APPROVE\n\nThanks.");
    expect(visibleText(safe)).toBe(visibleText(text));
  });

  it("leaves text without such lines exactly as it was", () => {
    for (const text of [
      "Use `/merge` only after CI.",
      "See src/app.ts and /usr/local/bin/tool.",
      "  /merge is indented, so GitLab ignores it",
      "// a comment\n/* another */\n/usr/bin/env node",
      "```ts\nconst path = \"/merge\";\n```",
      "> /merge",
      "",
    ]) {
      expect(neutralizeQuickActions(text), text).toBe(text);
      expect(gitLabRuns(text), text).toBe(false);
    }
  });

  it("indents a code block that holds such a line, so the code itself stays the same", () => {
    const text = "Ignore the build output:\n\n```suggestion\n/build\n/todo\n  nested/\n\nlast\n```\n\nDone.";

    const safe = neutralizeQuickActions(text);

    expect(safe).toBe("Ignore the build output:\n\n ```suggestion\n /build\n /todo\n   nested/\n\n last\n```\n\nDone.");
    expect(gitLabRuns(safe)).toBe(false);
    expect(codeBlocks(safe)).toEqual(codeBlocks(text));
    expect(codeBlocks(safe)).toEqual(["/build\n/todo\n  nested/\n\nlast\n"]);
  });

  it("handles tilde fences, longer fences, and a fence that is already indented", () => {
    for (const text of [
      "~~~\n/merge\n~~~",
      "````md\n```\n/merge\n```\n````",
      "  ```\n  /x\n/merge\n  ```",
    ]) {
      const safe = neutralizeQuickActions(text);
      expect(gitLabRuns(safe), text).toBe(false);
      expect(codeBlocks(safe), text).toEqual(codeBlocks(text));
    }
  });

  it("stays safe when the fence is never closed, or is indented too far to move", () => {
    const unclosed = neutralizeQuickActions("```\ncode\n/merge");
    const deep = neutralizeQuickActions("   ```\n/merge\n   ```");

    expect(unclosed).toBe(" ```\n code\n /merge");
    expect(codeBlocks(unclosed)).toEqual(codeBlocks("```\ncode\n/merge"));
    expect(deep).toBe("   ```\n\\/merge\n   ```");
    expect(gitLabRuns(unclosed)).toBe(false);
    expect(gitLabRuns(deep)).toBe(false);
  });

  it("stays safe when GitLab reads the Markdown differently than expected", () => {
    // Wrappers that could make GitLab see the fence as something else, and the command as plain text.
    for (const text of [
      "$$\n```\n$$\n/merge\n```",
      ">>>\n```\n>>>\n\n/merge",
      "<pre>\n\n```\n</pre>\n\n/merge\n```",
      "<div>\n```\n\n/approve\n```",
      "- item\n  ```\n  code\n/merge",
      "```a`b\n/merge\n```",
      "text\r\n\r/merge",
      "\r/merge",
      "/merge\r",
      "```\n/merge\n```\n/approve\n```\n/close",
    ]) {
      const safe = neutralizeQuickActions(text);
      expect(gitLabRuns(safe), JSON.stringify(text)).toBe(false);
      // The guarantee itself: no line starts with a slash and a name.
      expect(safe.split("\n").filter((line) => /^\/[^\s/*][^\s/]*(?:\s|$)/.test(line)), JSON.stringify(text)).toEqual([]);
    }
  });

  it("gives the same result when it runs twice", () => {
    const text = "/merge\n\n```\n/todo\n```\n";
    const once = neutralizeQuickActions(text);

    expect(codeBlocks(neutralizeQuickActions(once))).toEqual(codeBlocks(text));
    expect(gitLabRuns(neutralizeQuickActions(once))).toBe(false);
  });
});
