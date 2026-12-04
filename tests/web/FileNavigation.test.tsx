import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeFilePath, FileNavigation, scrollToReveal } from "../../web/components/FileNavigation";
import type { ReviewComment } from "../../web/types";
import { review } from "../fixtures";

const files = [
  { path: "README.md", additions: 3, deletions: 0 },
  { path: "src/ledger/post.ts", additions: 40, deletions: 12 },
  { path: "src/ledger/retry.ts", additions: 9, deletions: 1 },
  ...["accounts", "audit", "balance", "entries", "errors"].map((name) => ({ path: `src/ledger/${name}.ts`, additions: 1, deletions: 0 })),
];

function finding(id: string, path: string, severity: ReviewComment["severity"]): ReviewComment {
  return { ...review.comments[0], id, path, severity };
}

const findings: ReviewComment[] = [
  finding("S1", "src/ledger/post.ts", "nit"),
  finding("S2", "src/ledger/post.ts", "bug"),
  finding("S3", "src/ledger/retry.ts", "suggestion"),
  review.comments[1],
];

function renderFiles(overrides: Partial<Parameters<typeof FileNavigation>[0]> = {}) {
  const props = {
    files,
    changedFiles: files.length,
    comments: findings,
    activePath: "README.md",
    viewedPaths: new Set<string>(),
    canMarkViewed: true,
    onSelect: vi.fn(),
    ...overrides,
  };
  return { ...render(<FileNavigation {...props} />), props };
}

function file(path: string) {
  return screen.getByRole("button", { name: `Open ${path}` });
}

afterEach(() => vi.restoreAllMocks());

describe("FileNavigation", () => {
  it("shows a filename with the useful end of its parent path", () => {
    expect(describeFilePath("packages/web/src/components/review/FileCard.tsx")).toEqual({
      name: "FileCard.tsx",
      directory: "…/components/review",
    });
    expect(describeFilePath("README.md")).toEqual({ name: "README.md", directory: "Repository root" });
  });

  it("opens the file that was clicked and marks the open one", async () => {
    const { props } = renderFiles({ activePath: "src/ledger/post.ts" });

    expect(file("src/ledger/post.ts")).toHaveClass("active");
    await userEvent.click(file("src/ledger/retry.ts"));

    expect(props.onSelect).toHaveBeenCalledWith("src/ledger/retry.ts");
  });

  it("says on each file how many findings it has, in the colour of the most severe one", () => {
    renderFiles();

    expect(file("src/ledger/post.ts")).toHaveAccessibleDescription("2 findings");
    expect(within(file("src/ledger/post.ts")).getByText("2")).toHaveClass("severity-bug");
    expect(file("src/ledger/retry.ts")).toHaveAccessibleDescription("1 finding");
    expect(within(file("src/ledger/retry.ts")).getByText("1")).toHaveClass("severity-suggestion");
    // A file without findings is described by its `title`, the path, and by nothing about findings.
    expect(file("README.md")).toHaveAccessibleDescription("README.md");
    expect(file("README.md").querySelector(".file-finding-count")).toBeNull();
  });

  it("counts a comment the user wrote by hand, which has no severity", () => {
    const own: ReviewComment = { ...finding("H1", "README.md", undefined), author: "user" };
    renderFiles({ comments: [own] });

    expect(file("README.md")).toHaveAccessibleDescription("1 finding");
    expect(file("README.md").querySelector(".file-finding-count")?.className).not.toMatch(/severity-/);
  });

  it("lists only the files with findings on request, and all of them again", async () => {
    renderFiles();
    const all = screen.getByRole("button", { name: "All 8" });
    const withFindings = screen.getByRole("button", { name: "With findings 2" });
    expect(all).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(withFindings);

    expect(withFindings).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Open README.md" })).not.toBeInTheDocument();
    expect(file("src/ledger/post.ts")).toBeVisible();
    expect(file("src/ledger/retry.ts")).toBeVisible();

    await userEvent.click(all);

    expect(file("README.md")).toBeVisible();
  });

  it("offers no filter for a list short enough to read at a glance", () => {
    renderFiles({ files: files.slice(0, 7) });

    expect(screen.queryByRole("button", { name: /With findings/ })).not.toBeInTheDocument();
    expect(file("src/ledger/post.ts")).toHaveAccessibleDescription("2 findings");
  });

  it("offers no filter when it would not shorten the list", () => {
    const { rerender, props } = renderFiles({ comments: [] });
    expect(screen.queryByRole("button", { name: /With findings/ })).not.toBeInTheDocument();

    rerender(<FileNavigation {...props} comments={files.map((item, index) => finding(`S${index}`, item.path, "nit"))} />);

    expect(screen.queryByRole("button", { name: /With findings/ })).not.toBeInTheDocument();
    expect(file("README.md")).toHaveAccessibleDescription("1 finding");
  });

  it("lists every file again when the findings that filtered the list are gone", async () => {
    const { rerender, props } = renderFiles();
    await userEvent.click(screen.getByRole("button", { name: "With findings 2" }));

    rerender(<FileNavigation {...props} comments={[]} />);

    expect(file("README.md")).toBeVisible();
  });

  it("folds the list away and keeps the heading with its count", async () => {
    renderFiles({ viewedPaths: new Set(["README.md"]) });
    const heading = screen.getByRole("button", { name: "Files changed" });
    expect(heading).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("1 / 8 viewed")).toBeVisible();

    await userEvent.click(heading);

    expect(heading).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("navigation", { name: "Changed files" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All 8" })).not.toBeInTheDocument();
    expect(screen.getByText("1 / 8 viewed")).toBeVisible();

    await userEvent.click(heading);

    expect(screen.getByRole("navigation", { name: "Changed files" })).toBeVisible();
    expect(screen.getByRole("button", { name: "All 8" })).toBeVisible();
  });

  it("shows which files are viewed, and only a file count on a host without that flag", () => {
    const { rerender, props } = renderFiles({ viewedPaths: new Set(["README.md"]) });
    expect(file("README.md")).toHaveClass("viewed");
    expect(file("README.md").querySelector(".file-viewed-mark")).not.toBeNull();
    expect(file("src/ledger/post.ts")).not.toHaveClass("viewed");

    rerender(<FileNavigation {...props} canMarkViewed={false} viewedPaths={new Set()} />);

    expect(screen.queryByText(/viewed/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Files changed" }).closest(".panel-section-heading")?.querySelector("strong"))
      .toHaveTextContent(/^8$/);
  });

  it("scrolls only its own list to bring the open file into view when another file opens", () => {
    // The test DOM lays nothing out, so the boxes of a list 100px tall and of a row below its edge are given here.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = this.matches(".file-list") ? { top: 40, bottom: 140 } : { top: 190, bottom: 242 };
      return { ...box, left: 0, right: 0, x: 0, y: box.top, width: 0, height: box.bottom - box.top, toJSON: () => box };
    });
    const pageScroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const { rerender, props } = renderFiles();
    const list = screen.getByRole("navigation", { name: "Changed files" });
    list.scrollTop = 0;

    rerender(<FileNavigation {...props} activePath="src/ledger/retry.ts" />);

    expect(list.scrollTop).toBe(102);
    expect(pageScroll).not.toHaveBeenCalled();
  });

  it("works out how far a list scrolls to show a row in full", () => {
    const list = { top: 40, bottom: 140 };

    expect(scrollToReveal(list, { top: 190, bottom: 242 })).toBe(102);
    expect(scrollToReveal(list, { top: 10, bottom: 62 })).toBe(-30);
    expect(scrollToReveal(list, { top: 60, bottom: 112 })).toBe(0);
  });
});
