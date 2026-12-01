import {
  parseDiffFromFile,
  parsePatchFiles,
  type DiffLineAnnotation,
  type FileDiffMetadata,
} from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import {
  AlignJustify,
  Check,
  ChevronRight,
  Columns2,
  ExternalLink,
  FileCode2,
  LoaderCircle,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Rows3,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FileContext } from "../../src/host/review-host";
import { useHost } from "../host";
import type {
  CommentActions,
  LineCommentDraft,
  LineCommentDraftActions,
  ReviewComment,
  UserCommentThread,
  UserThreadActions,
} from "../types";
import { ReviewCommentCard, sendLabel } from "./ReviewCommentCard";
import { sendOnEnter } from "./SendOnEnter";
import { userThreadCardId, UserCommentThreadCard } from "./UserCommentThread";

type Props = CommentActions & LineCommentDraftActions & UserThreadActions & {
  patch: string;
  activePath: string;
  fileUrls: Record<string, string>;
  comments: ReviewComment[];
  userThreads: UserCommentThread[];
  reviewerLanguage?: string;
  focusedCommentId: string | null;
  focusedThreadId: string | null;
  viewMode: "single" | "all";
  onViewModeChange: (mode: "single" | "all") => void;
  diffStyle: "unified" | "split";
  onDiffStyleChange: (style: "unified" | "split") => void;
  theme?: "light" | "dark";
  loadFileContext: (path: string) => Promise<FileContext>;
  viewedPaths: ReadonlySet<string>;
  /** Absent when the host has no "viewed" flag; the file then has no Viewed checkbox. */
  onViewedChange?: (path: string, viewed: boolean) => void;
};

export function DiffPanel({
  patch,
  activePath,
  fileUrls,
  comments,
  userThreads,
  reviewerLanguage = "English",
  focusedCommentId,
  focusedThreadId,
  viewMode,
  onViewModeChange,
  diffStyle,
  onDiffStyleChange,
  theme = "light",
  loadFileContext,
  viewedPaths,
  onViewedChange,
  drafts,
  onCreateDraft,
  onChangeDraft,
  onRemoveDraft,
  onSendDraft,
  onAddComment,
  replyMessages,
  dismissalReasons,
  onReplyChange,
  onDismissalChange,
  onSendReply,
  onSelectFinding,
  ...commentActions
}: Props) {
  const files = useMemo(
    () => parsePatchFiles(patch, "reviewonator", true).flatMap((item) => item.files),
    [patch],
  );
  const visibleFiles = viewMode === "all"
    ? files
    : files.filter((item) => item.name === activePath);

  if (visibleFiles.length === 0) {
    return (
      <div className="empty-state">
        <FileCode2 size={28} />
        <h2>No renderable diff</h2>
        <p>This file may be binary or contain metadata-only changes.</p>
      </div>
    );
  }

  return (
    <div className="diff-view">
      <div className="view-mode-toolbar" aria-label="Diff view mode">
        <div className="view-control-group">
          <span>Files</span>
          <div className="view-mode-toggle">
            <button
              type="button"
              className={viewMode === "single" ? "active" : ""}
              aria-pressed={viewMode === "single"}
              onClick={() => onViewModeChange("single")}
            >
              <Square aria-hidden="true" size={13} />
              Single file
            </button>
            <button
              type="button"
              className={viewMode === "all" ? "active" : ""}
              aria-pressed={viewMode === "all"}
              onClick={() => onViewModeChange("all")}
            >
              <Rows3 aria-hidden="true" size={14} />
              All files
            </button>
          </div>
        </div>
        <div className="view-control-group">
          <span>Diff</span>
          <div className="view-mode-toggle">
            <button
              type="button"
              className={diffStyle === "unified" ? "active" : ""}
              aria-pressed={diffStyle === "unified"}
              onClick={() => onDiffStyleChange("unified")}
            >
              <AlignJustify aria-hidden="true" size={13} />
              Unified
            </button>
            <button
              type="button"
              className={diffStyle === "split" ? "active" : ""}
              aria-pressed={diffStyle === "split"}
              onClick={() => onDiffStyleChange("split")}
            >
              <Columns2 aria-hidden="true" size={14} />
              Split
            </button>
          </div>
        </div>
        <p className="line-comment-hint">
          <MessageSquarePlus aria-hidden="true" size={14} />
          Hover any line and press <strong>+</strong> to comment.
        </p>
      </div>

      <div
        key={viewMode === "single" ? activePath : "all-files"}
        className={viewMode === "all" ? "all-files-stack" : "single-file-stack"}
      >
        {visibleFiles.map((file) => {
          const lineAnnotations = buildLineAnnotations(file.name, comments, userThreads, drafts);
          return (
            <FileDiffCard
              key={file.name}
              file={file}
              fileUrl={fileUrls[file.name]}
              annotations={lineAnnotations}
              reviewerLanguage={reviewerLanguage}
              focusedCommentId={focusedCommentId}
              focusedThreadId={focusedThreadId}
              commentActions={commentActions}
              threadActions={{
                replyMessages,
                dismissalReasons,
                onReplyChange,
                onDismissalChange,
                onSendReply,
                onSelectFinding,
              }}
              diffStyle={diffStyle}
              theme={theme}
              loadFileContext={loadFileContext}
              viewed={viewedPaths.has(file.name)}
              onViewedChange={onViewedChange}
              onCreateDraft={onCreateDraft}
              onChangeDraft={onChangeDraft}
              onRemoveDraft={onRemoveDraft}
              onSendDraft={onSendDraft}
              onAddComment={onAddComment}
            />
          );
        })}
      </div>
    </div>
  );
}

type LineAnnotationContent = {
  comments: ReviewComment[];
  userThreads: UserCommentThread[];
  draft?: LineCommentDraft;
};

export function buildLineAnnotations(
  path: string,
  comments: ReviewComment[],
  userThreads: UserCommentThread[],
  drafts: LineCommentDraft[],
): DiffLineAnnotation<LineAnnotationContent>[] {
  const grouped = new Map<string, DiffLineAnnotation<LineAnnotationContent>>();
  const getAnnotation = (side: "deletions" | "additions", lineNumber: number) => {
    const key = `${side}:${lineNumber}`;
    const existing = grouped.get(key);
    if (existing) return existing;
    const annotation: DiffLineAnnotation<LineAnnotationContent> = {
      side,
      lineNumber,
      metadata: { comments: [], userThreads: [] },
    };
    grouped.set(key, annotation);
    return annotation;
  };

  for (const comment of comments) {
    if (comment.type === "line" && comment.path === path && comment.line) {
      getAnnotation(comment.side === "LEFT" ? "deletions" : "additions", comment.line).metadata.comments.push(comment);
    }
  }
  for (const thread of userThreads) {
    if (thread.path === path) {
      getAnnotation(thread.side === "LEFT" ? "deletions" : "additions", thread.line)
        .metadata.userThreads.push(thread);
    }
  }
  for (const draft of drafts) {
    if (draft.path === path) {
      getAnnotation(draft.side === "LEFT" ? "deletions" : "additions", draft.line).metadata.draft = draft;
    }
  }
  return [...grouped.values()];
}

export function fileSectionId(path: string): string {
  return `file-${path.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function FileDiffCard({
  file,
  fileUrl,
  annotations,
  reviewerLanguage,
  focusedCommentId,
  focusedThreadId,
  commentActions,
  threadActions,
  diffStyle,
  theme,
  loadFileContext,
  viewed,
  onViewedChange,
  onCreateDraft,
  onChangeDraft,
  onRemoveDraft,
  onSendDraft,
  onAddComment,
}: {
  file: FileDiffMetadata;
  fileUrl: string | undefined;
  viewed: boolean;
  onViewedChange?: (path: string, viewed: boolean) => void;
  annotations: DiffLineAnnotation<LineAnnotationContent>[];
  reviewerLanguage: string;
  focusedCommentId: string | null;
  focusedThreadId: string | null;
  commentActions: CommentActions;
  threadActions: UserThreadActions;
  diffStyle: "unified" | "split";
  theme: "light" | "dark";
  loadFileContext: (path: string) => Promise<FileContext>;
} & Pick<LineCommentDraftActions, "onCreateDraft" | "onChangeDraft" | "onRemoveDraft" | "onSendDraft" | "onAddComment">) {
  const host = useHost();
  const containerRef = useRef<HTMLElement>(null);
  const [shouldLoad, setShouldLoad] = useState(false);
  const [context, setContext] = useState<FileContext | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(viewed);
  const [collapsedForViewed, setCollapsedForViewed] = useState(viewed);

  // Marking a file as viewed collapses it and unmarking expands it; the toggle can still peek in between.
  if (collapsedForViewed !== viewed) {
    setCollapsedForViewed(viewed);
    setCollapsed(viewed);
  }

  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setShouldLoad(true);
        observer.disconnect();
      }
    }, { rootMargin: "400px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!shouldLoad || collapsed || context || contextError) return;
    let active = true;
    loadFileContext(file.name)
      .then((loaded) => { if (active) setContext(loaded); })
      .catch((error: unknown) => {
        if (active) setContextError(error instanceof Error ? error.message : "Context unavailable");
      });
    return () => { active = false; };
  }, [collapsed, context, contextError, file.name, loadFileContext, shouldLoad]);

  const expandableFile = useMemo(
    () => context ? buildExpandableDiff(file, context) : file,
    [context, file],
  );

  return (
    <section
      className={`diff-panel ${collapsed ? "collapsed" : ""}`}
      id={fileSectionId(file.name)}
      ref={containerRef}
    >
      <div className="diff-toolbar">
        <h2>
          <button
            type="button"
            className="diff-file-toggle"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((current) => !current)}
          >
            <ChevronRight aria-hidden="true" size={14} />
            <span>{file.name}</span>
          </button>
        </h2>
        <div className="diff-toolbar-actions">
          {!collapsed && !context && !contextError && (
            <span className="context-status"><LoaderCircle className="spin" size={13} /> Loading context</span>
          )}
          {!collapsed && context && (
            <span className="context-status context-ready"><Check size={13} /> Expandable context</span>
          )}
          {!collapsed && contextError && <span className="context-status context-error" title={contextError}>Context unavailable</span>}
          <a className="secondary-button" href={fileUrl} target="_blank" rel="noreferrer">
            View full file on {host.name}
            <ExternalLink aria-hidden="true" size={15} />
          </a>
          {onViewedChange && (
            <label className="viewed-toggle">
              <input
                type="checkbox"
                checked={viewed}
                onChange={(event) => onViewedChange(file.name, event.target.checked)}
              />
              Viewed
            </label>
          )}
        </div>
      </div>
      {!collapsed && <div className="diff-surface">
        <RenderedFileDiff
          file={expandableFile}
          annotations={annotations}
          reviewerLanguage={reviewerLanguage}
          focusedCommentId={focusedCommentId}
          focusedThreadId={focusedThreadId}
          commentActions={commentActions}
          threadActions={threadActions}
          diffStyle={diffStyle}
          theme={theme}
          path={file.name}
          onCreateDraft={onCreateDraft}
          onChangeDraft={onChangeDraft}
          onRemoveDraft={onRemoveDraft}
          onSendDraft={onSendDraft}
          onAddComment={onAddComment}
        />
      </div>}
    </section>
  );
}

export function buildExpandableDiff(file: FileDiffMetadata, context: FileContext): FileDiffMetadata {
  try {
    const expanded = parseDiffFromFile(
      {
        name: file.prevName ?? file.name,
        contents: context.oldContent ?? "",
        cacheKey: `${file.prevObjectId ?? "empty"}:full`,
      },
      {
        name: file.name,
        contents: context.newContent ?? "",
        cacheKey: `${file.newObjectId ?? "empty"}:full`,
      },
      { context: 3 },
      true,
    );
    // Full-file contents that do not reproduce the patch (a stale or wrong revision) would render an
    // empty diff, so the GitHub patch stays authoritative in that case.
    return expanded.hunks.length > 0 ? expanded : file;
  } catch {
    return file;
  }
}

function RenderedFileDiff({
  file,
  annotations,
  reviewerLanguage,
  focusedCommentId,
  focusedThreadId,
  commentActions,
  threadActions,
  diffStyle,
  theme,
  path,
  onCreateDraft,
  onChangeDraft,
  onRemoveDraft,
  onSendDraft,
  onAddComment,
}: {
  file: FileDiffMetadata;
  annotations: DiffLineAnnotation<LineAnnotationContent>[];
  reviewerLanguage: string;
  focusedCommentId: string | null;
  focusedThreadId: string | null;
  commentActions: CommentActions;
  threadActions: UserThreadActions;
  diffStyle: "unified" | "split";
  theme: "light" | "dark";
  path: string;
} & Pick<LineCommentDraftActions, "onCreateDraft" | "onChangeDraft" | "onRemoveDraft" | "onSendDraft" | "onAddComment">) {
  return (
    <FileDiff<LineAnnotationContent>
      fileDiff={file}
      options={{
        themeType: theme,
        theme: { light: "github-light", dark: "github-dark" },
        diffStyle,
        diffIndicators: "classic",
        hunkSeparators: "line-info",
        expansionLineCount: 10,
        overflow: "scroll",
        disableFileHeader: true,
        enableGutterUtility: true,
        lineHoverHighlight: "both",
      }}
      lineAnnotations={annotations}
      renderGutterUtility={(getHoveredLine) => (
        <button
          className="diff-comment-trigger"
          type="button"
          aria-label="Add a comment to this line"
          title="Comment on this line"
          onClick={() => {
            const hovered = getHoveredLine();
            if (!hovered) return;
            onCreateDraft({
              path,
              line: hovered.lineNumber,
              side: hovered.side === "deletions" ? "LEFT" : "RIGHT",
            });
          }}
        >
          <Plus aria-hidden="true" size={13} />
        </button>
      )}
      renderAnnotation={(annotation) => annotation.metadata ? (
        <div className="line-annotation-stack">
          {annotation.metadata.userThreads.map((thread) => (
            <UserCommentThreadCard
              key={thread.id}
              thread={thread}
              focused={thread.id === focusedThreadId}
              agentPending={commentActions.agentPending}
              queueing={commentActions.queueing}
              {...threadActions}
            />
          ))}
          {annotation.metadata.comments.map((comment) => (
            <ReviewCommentCard
              key={comment.id}
              comment={comment}
              reviewerLanguage={reviewerLanguage}
              focused={comment.id === focusedCommentId}
              {...commentActions}
            />
          ))}
          {annotation.metadata.draft && (
            <LineCommentDraftCard
              draft={annotation.metadata.draft}
              agentPending={commentActions.agentPending}
              queueing={commentActions.queueing}
              onChangeDraft={onChangeDraft}
              onRemoveDraft={onRemoveDraft}
              onSendDraft={onSendDraft}
              onAddComment={onAddComment}
            />
          )}
        </div>
      ) : null}
    />
  );
}

export function LineCommentDraftCard({
  draft,
  agentPending,
  queueing = false,
  onChangeDraft,
  onRemoveDraft,
  onSendDraft,
  onAddComment,
}: {
  draft: LineCommentDraft;
  agentPending: boolean;
  queueing?: boolean;
} & Pick<LineCommentDraftActions, "onChangeDraft" | "onRemoveDraft" | "onSendDraft" | "onAddComment">) {
  const location = { path: draft.path, line: draft.line, side: draft.side };
  return (
    <section
      id={userThreadCardId(draft.id)}
      className="line-comment-draft"
      aria-label={`Your comment for ${draft.path} line ${draft.line}`}
    >
      <div className="line-comment-draft-heading">
        <span><MessageSquarePlus aria-hidden="true" size={14} /> Your comment</span>
        <button
          type="button"
          aria-label="Discard this comment"
          title="Discard"
          onClick={() => onRemoveDraft(location)}
        >
          <Trash2 aria-hidden="true" size={13} />
        </button>
      </div>
      <textarea
        autoFocus
        rows={3}
        value={draft.message}
        placeholder="Write your comment. Add it as written, or send it to the AI agent to check it against the code first."
        onChange={(event) => onChangeDraft(location, event.target.value)}
        onKeyDown={sendOnEnter(() => {
          if (draft.message.trim() && !agentPending) onSendDraft(location);
        })}
      />
      <div className="line-comment-draft-footer">
        <small>
          Add it to the review as you wrote it, or send it to the AI agent to check first. Either way it stays pending until you include it.
          {" "}<kbd>Enter</kbd> sends it to the AI agent, <kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line.
        </small>
        <div className="line-comment-draft-actions">
          <button
            className="secondary-button"
            type="button"
            disabled={!draft.message.trim()}
            onClick={() => onAddComment(location)}
          >
            <Plus aria-hidden="true" size={13} />
            Add comment
          </button>
          <button
            className="finding-discussion-send"
            type="button"
            disabled={!draft.message.trim() || agentPending}
            onClick={() => onSendDraft(location)}
          >
            {agentPending ? <RotateCcw aria-hidden="true" size={13} /> : <Send aria-hidden="true" size={13} />}
            {sendLabel(agentPending, queueing)}
          </button>
        </div>
      </div>
    </section>
  );
}
