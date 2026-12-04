import { type ReactNode, useLayoutEffect, useRef } from "react";

type Span = { top: number; bottom: number };

/** The lists of the panel that scroll on their own; `web/styles.css` names the same ones. */
const scrollingLists = ".navigation-section > :is(.file-list, .my-comment-list, .finding-list, .commit-list)";

export type NavigationTab = "comments" | "files";

type Props = {
  tab: NavigationTab;
  onTabChange: (tab: NavigationTab) => void;
  /** Null while there is no count to give, as before the findings of an early review arrive. */
  commentCount: number | null;
  fileCount: number;
  /** What the reviewer has to decide and answer: their own comments and the findings. */
  comments: ReactNode;
  /** Where the change is: its files and its commits. */
  files: ReactNode;
};

/**
 * The left panel: the comments on one tab and the files on the other, so neither list takes room from
 * the other. A list in it that does not fit ends in the middle of a row, which shows that it scrolls.
 */
export function NavigationPanel({ tab, onTabChange, commentCount, fileCount, comments, files }: Props) {
  const panel = useRef<HTMLElement>(null);

  // As a tab is shown, before its lists bring their open row into view: a row they scroll to must not be cut off.
  useLayoutEffect(() => {
    if (panel.current) cutListsAtHalfRows(panel.current);
  }, [tab]);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const cut = () => cutListsAtHalfRows(element);
    // The height a list gets changes with the size of the panel and with what the lists hold or hide.
    const resized = new ResizeObserver(cut);
    resized.observe(element);
    const changed = new MutationObserver(cut);
    changed.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, []);

  const tabs: Array<{ id: NavigationTab; label: string; count: number | null; content: ReactNode }> = [
    { id: "comments", label: "Comments", count: commentCount, content: comments },
    { id: "files", label: "Files", count: fileCount, content: files },
  ];

  return (
    <aside ref={panel} className="navigation-panel">
      <div className="navigation-tabs" role="tablist" aria-label="Navigation">
        {tabs.map(({ id, label, count }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`navigation-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`navigation-${id}`}
            className={tab === id ? "active" : ""}
            onClick={() => onTabChange(id)}
          >
            {label}{count !== null && <> <span>{count}</span></>}
          </button>
        ))}
      </div>
      {/* Both stay in the page, so a list keeps its filter and its place while the other tab is open. */}
      {tabs.map(({ id, content }) => (
        <div
          key={id}
          role="tabpanel"
          id={`navigation-${id}`}
          aria-labelledby={`navigation-tab-${id}`}
          className="navigation-tabpanel"
          hidden={tab !== id}
        >
          {content}
        </div>
      ))}
    </aside>
  );
}

function cutListsAtHalfRows(panel: HTMLElement) {
  const lists = [...panel.querySelectorAll<HTMLElement>(scrollingLists)];
  // A list at its end would lose its place while it is measured at full height.
  const scrolled = lists.map((list) => list.scrollTop);
  for (const list of lists) list.style.maxHeight = "";
  // From the top down, because the height one list gives up goes to the lists below it.
  for (const list of lists) {
    const box = list.getBoundingClientRect();
    const cut = halfRowCut(box.height, rowsOf(list, box.top));
    if (cut !== null) list.style.maxHeight = `${cut}px`;
  }
  lists.forEach((list, index) => {
    list.scrollTop = scrolled[index];
  });
}

/** Where each row of a list sits below the top of the list, wherever the list is scrolled to. */
function* rowsOf(list: HTMLElement, top: number): Generator<Span> {
  const offset = list.scrollTop - top;
  for (const row of Array.from(list.children)) {
    const box = row.getBoundingClientRect();
    yield { top: box.top + offset, bottom: box.bottom + offset };
  }
}

/**
 * The height at which a list that does not fit should end: the middle of the last row whose middle fits.
 * Rows are measured from the top of the list. Null when every row fits, or not even half of the first one.
 */
export function halfRowCut(height: number, rows: Iterable<Span>): number | null {
  let cut: number | null = null;
  for (const row of rows) {
    const middle = (row.top + row.bottom) / 2;
    // Half a pixel of slack: boxes are fractions of a pixel and a list that fits must not be cut.
    if (row.bottom <= height + 0.5) {
      cut = middle;
      continue;
    }
    return middle <= height ? middle : cut;
  }
  return null;
}
