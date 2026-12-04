import { CheckCircle2, FileDiff, MessageSquare } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { PullRequest } from "../../src/domain/pull-request";
import type { ReviewComment } from "../types";
import { FoldingHeading } from "./FoldingHeading";
import { severityOrder } from "./SeverityBadge";

type Props = {
  files: PullRequest["files"];
  changedFiles: number;
  /** Every finding of the review; the ones on a line say which files have something to decide. */
  comments: ReviewComment[];
  activePath: string;
  viewedPaths: Set<string>;
  /** False on a host that has no Viewed flag for files. */
  canMarkViewed: boolean;
  onSelect: (path: string) => void;
};

type FileFindings = { count: number; severity?: NonNullable<ReviewComment["severity"]> };

/** A shorter list is read at a glance, so a filter would only add a control. */
const shortestListToFilter = 8;

export function FileNavigation({ files, changedFiles, comments, activePath, viewedPaths, canMarkViewed, onSelect }: Props) {
  const id = useId();
  const list = useRef<HTMLElement>(null);
  const activeFile = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(true);
  const [onlyWithFindings, setOnlyWithFindings] = useState(false);
  const findings = useMemo(() => findingsByPath(comments), [comments]);
  const filesWithFindings = files.filter((file) => findings.has(file.path));
  // The filter is offered only while it shortens a long list, and a list it no longer shortens shows every file.
  const canFilter = files.length >= shortestListToFilter
    && filesWithFindings.length > 0
    && filesWithFindings.length < files.length;
  const filtered = canFilter && onlyWithFindings;
  const listed = filtered ? filesWithFindings : files;
  const viewedCount = files.filter((file) => viewedPaths.has(file.path)).length;

  // The list scrolls on its own, so the open file is brought into it whenever it changes or the list comes back.
  // Only the list moves: `scrollIntoView` would also scroll the page where the panel sits above the diff.
  useEffect(() => {
    if (!list.current || !activeFile.current) return;
    list.current.scrollTop += scrollToReveal(
      list.current.getBoundingClientRect(),
      activeFile.current.getBoundingClientRect(),
    );
  }, [activePath, open, filtered]);

  return (
    <section className="navigation-section">
      <FoldingHeading
        open={open}
        controls={`${id}-list`}
        onToggle={() => setOpen(!open)}
        count={canMarkViewed ? `${viewedCount} / ${changedFiles} viewed` : changedFiles}
      >
        <FileDiff size={15} /> Files changed
      </FoldingHeading>
      {open && canFilter && (
        <div className="view-mode-toggle file-filter" role="group" aria-label="Files listed">
          <button
            type="button"
            className={filtered ? "active" : ""}
            aria-pressed={filtered}
            onClick={() => setOnlyWithFindings(true)}
          >
            With findings <span>{filesWithFindings.length}</span>
          </button>
          <button
            type="button"
            className={filtered ? "" : "active"}
            aria-pressed={!filtered}
            onClick={() => setOnlyWithFindings(false)}
          >
            All <span>{files.length}</span>
          </button>
        </div>
      )}
      <nav ref={list} className="file-list" id={`${id}-list`} aria-label="Changed files" hidden={!open}>
        {listed.map((file, index) => {
          const path = describeFilePath(file.path);
          const viewed = viewedPaths.has(file.path);
          const active = activePath === file.path;
          const fileFindings = findings.get(file.path);
          const findingsId = `${id}-findings-${index}`;
          return (
            <button
              type="button"
              key={file.path}
              ref={active ? activeFile : undefined}
              className={[active ? "active" : "", viewed ? "viewed" : ""].filter(Boolean).join(" ")}
              aria-label={`Open ${file.path}`}
              aria-describedby={fileFindings ? findingsId : undefined}
              title={file.path}
              onClick={() => onSelect(file.path)}
            >
              <span className="file-identity">
                <strong>{path.name}</strong>
                <span>{path.directory}</span>
              </span>
              <small className="file-changes">
                {fileFindings && (
                  <span
                    id={findingsId}
                    className={["file-finding-count", fileFindings.severity ? `severity-${fileFindings.severity}` : ""].filter(Boolean).join(" ")}
                  >
                    <MessageSquare aria-hidden="true" size={11} />
                    {fileFindings.count}
                    <span className="visually-hidden">{fileFindings.count === 1 ? " finding" : " findings"}</span>
                  </span>
                )}
                {viewed && <CheckCircle2 className="file-viewed-mark" aria-hidden="true" size={13} />}
                <b>+{file.additions}</b><i>−{file.deletions}</i>
              </small>
            </button>
          );
        })}
      </nav>
    </section>
  );
}

/** How many findings sit on the lines of each file, and the most severe severity among them. */
function findingsByPath(comments: ReviewComment[]): Map<string, FileFindings> {
  const byPath = new Map<string, FileFindings>();
  for (const comment of comments) {
    if (comment.type !== "line" || !comment.path) continue;
    const entry = byPath.get(comment.path) ?? { count: 0 };
    entry.count += 1;
    if (comment.severity && (!entry.severity || severityOrder.indexOf(comment.severity) < severityOrder.indexOf(entry.severity))) {
      entry.severity = comment.severity;
    }
    byPath.set(comment.path, entry);
  }
  return byPath;
}

type VerticalBox = Pick<DOMRect, "top" | "bottom">;

/** How far a list scrolls to show a row in full: up when negative, and not at all when the row is inside it. */
export function scrollToReveal(list: VerticalBox, row: VerticalBox): number {
  if (row.top < list.top) return row.top - list.top;
  if (row.bottom > list.bottom) return row.bottom - list.bottom;
  return 0;
}

export function describeFilePath(path: string): { name: string; directory: string } {
  const parts = path.split("/");
  const name = parts.pop() || path;
  const parentParts = parts.length > 2 ? parts.slice(-2) : parts;
  const directory = parentParts.join("/");
  return {
    name,
    directory: parts.length > 2 ? `…/${directory}` : directory || "Repository root",
  };
}
