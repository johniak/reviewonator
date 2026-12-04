import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { halfRowCut, NavigationPanel, type NavigationTab } from "../../web/components/NavigationPanel";

/** Rows 52px tall, 2px apart, under 4px of padding: the shape of the lists in the panel. */
function rows(count: number) {
  return Array.from({ length: count }, (_, index) => ({ top: 4 + index * 54, bottom: 56 + index * 54 }));
}

function Panel({ files = 10, tab = "files", commentCount = 12, onTabChange = () => {} }: {
  files?: number;
  tab?: NavigationTab;
  commentCount?: number | null;
  onTabChange?: (tab: NavigationTab) => void;
}) {
  return (
    <NavigationPanel
      tab={tab}
      onTabChange={onTabChange}
      commentCount={commentCount}
      fileCount={files}
      comments={<nav aria-label="Review findings"><button type="button">Finding S1</button></nav>}
      files={(
        <section className="navigation-section">
          <nav className="file-list" aria-label="Changed files">
            {Array.from({ length: files }, (_, index) => <button key={index} type="button">File {index}</button>)}
          </nav>
        </section>
      )}
    />
  );
}

afterEach(() => vi.restoreAllMocks());

describe("halfRowCut", () => {
  it("ends a list that does not fit in the middle of the last row whose middle fits", () => {
    expect(halfRowCut(200, rows(10))).toBe(192);
    expect(halfRowCut(191, rows(10))).toBe(138);
    expect(halfRowCut(192, rows(10))).toBe(192);
  });

  it("leaves a list alone when every row fits", () => {
    expect(halfRowCut(200, rows(3))).toBeNull();
    expect(halfRowCut(164, rows(3))).toBeNull();
    expect(halfRowCut(200, [])).toBeNull();
  });

  it("leaves a list alone when not even half of its first row fits", () => {
    expect(halfRowCut(20, rows(10))).toBeNull();
  });

  it("measures each row by itself, so rows of different heights are cut in their own middle", () => {
    const uneven = [{ top: 4, bottom: 44 }, { top: 46, bottom: 146 }, { top: 148, bottom: 188 }];

    expect(halfRowCut(120, uneven)).toBe(96);
    expect(halfRowCut(90, uneven)).toBe(24);
  });
});

describe("NavigationPanel", () => {
  it("puts the comments on the left tab and the files on the right one, and shows one of them", async () => {
    const onTabChange = vi.fn();
    render(<Panel tab="comments" files={48} onTabChange={onTabChange} />);

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Comments 12", "Files 48"]);
    expect(screen.getByRole("tab", { name: "Comments 12" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Files 48" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel", { name: "Comments 12" })).toContainElement(screen.getByRole("button", { name: "Finding S1" }));
    expect(screen.queryByRole("navigation", { name: "Changed files" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Files 48" }));

    expect(onTabChange).toHaveBeenCalledWith("files");
  });

  it("shows the files and hides the comments on the right tab", () => {
    render(<Panel tab="files" files={48} />);

    expect(screen.getByRole("tab", { name: "Files 48" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Files 48" })).toContainElement(screen.getByRole("navigation", { name: "Changed files" }));
    expect(screen.queryByRole("button", { name: "Finding S1" })).not.toBeInTheDocument();
  });

  it("gives no count of comments while there is none to give yet", () => {
    render(<Panel tab="comments" commentCount={null} />);

    expect(screen.getByRole("tab", { name: "Comments" })).toHaveAttribute("aria-selected", "true");
  });

  /** The test DOM lays nothing out, so a list 200px tall and its rows get their boxes here; a hidden one gets none. */
  function layOut() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = this.closest("[hidden]")
        ? { top: 0, bottom: 0 }
        : this.matches(".file-list")
        ? { top: 100, bottom: 300 }
        : rows(this.parentElement!.children.length).map((row) => ({ top: row.top + 100, bottom: row.bottom + 100 }))[
          [...this.parentElement!.children].indexOf(this)
        ];
      return { ...box, left: 0, right: 0, x: 0, y: box.top, width: 0, height: box.bottom - box.top, toJSON: () => box };
    });
  }

  it("ends a list that scrolls in the middle of a row, so the cut row shows there is more", () => {
    layOut();

    render(<Panel files={10} />);

    expect(screen.getByRole("navigation", { name: "Changed files" }).style.maxHeight).toBe("192px");
  });

  it("measures a list as its tab is shown, before the list brings its open row into view", () => {
    layOut();
    const { rerender } = render(<Panel tab="comments" />);
    const list = document.querySelector<HTMLElement>(".file-list")!;
    expect(list.style.maxHeight).toBe("");

    rerender(<Panel tab="files" />);

    // Not a moment later: a list that scrolled to its open row first would have that row cut off again.
    expect(list.style.maxHeight).toBe("192px");
  });

  it("gives a list its full height back once all of its rows fit", async () => {
    layOut();
    const { rerender } = render(<Panel files={10} />);
    const list = screen.getByRole("navigation", { name: "Changed files" });
    expect(list.style.maxHeight).toBe("192px");

    rerender(<Panel files={3} />);

    await waitFor(() => expect(list.style.maxHeight).toBe(""));
  });
});
