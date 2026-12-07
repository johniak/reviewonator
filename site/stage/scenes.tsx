import { ArrowRight, CheckCheck, CheckCircle2, EyeOff, MessageSquareText, OctagonAlert, RotateCcw, Send } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ComponentType, type DependencyList, type Dispatch, type ReactElement } from "react";
import type { ReviewEvent } from "../../src/domain/review";
import { MarkdownText } from "../../web/components/MarkdownText";
import { PrBriefing, PrBriefingPending } from "../../web/components/PrBriefing";
import { ReviewCommentCard } from "../../web/components/ReviewCommentCard";
import { ReviewFindingNavigation } from "../../web/components/ReviewFindingNavigation";
import { SeverityBadge } from "../../web/components/SeverityBadge";
import type { CommentActions, ReviewComment } from "../../web/types";
import { briefing, discussion, files, findings, pullRequest, reviewerLanguage, rowsEndingAt } from "../content";
import { shownReview, type Decisions, type Demo, type DemoAction } from "../demo";
import { DiffSnippet } from "./DiffSnippet";
import { useLoop, type Playback } from "./useLoop";

export type SceneProps = {
  playback: Playback;
  demo: Demo;
  dispatch: Dispatch<DemoAction>;
  /** Takes the visitor to the last step, where the review is confirmed. */
  onOpenPublish: () => void;
};

const people = { author: pullRequest.author, contributors: [] };
const [retry, config] = files;

/** The findings in the visitor's own wording, where they changed it. */
function worded(demo: Demo): ReviewComment[] {
  return findings.map((finding) => finding.id in demo.edits ? { ...finding, body: demo.edits[finding.id], edited: true } : finding);
}

/** What a finding card needs. Decisions and wording are the visitor's; there is no agent on this page to send anything to. */
function cardActions(review: Decisions, dispatch: Dispatch<DemoAction>): CommentActions {
  const shown = { selected: review.selected, rejected: review.rejected };
  return {
    agentPending: false,
    selectedIds: new Set(review.selected),
    rejectedIds: new Set(review.rejected),
    revisionMessages: {},
    onToggleSelected: (id) => dispatch({ type: "include", id, shown }),
    onToggleRejected: (id) => dispatch({ type: "reject", id, shown }),
    onRevisionChange: () => {},
    onSendRevision: async () => {},
    onEditComment: async (id, edit) => {
      dispatch({ type: "edit", id, body: edit.body, shown });
      return true;
    },
    onDeleteComment: async () => {},
  };
}

function Finding({ finding, review, dispatch }: { finding: ReviewComment; review: Decisions; dispatch: Dispatch<DemoAction> }) {
  return <ReviewCommentCard comment={finding} reviewerLanguage={reviewerLanguage} compact {...cardActions(review, dispatch)} />;
}

/**
 * Keeps the end of a scene in view when the scene is taller than the window, as if the reviewer had scrolled
 * down to it: what a scene is about, a reply or the buttons of a finding, is at its end. Content that replaces
 * what was there is shown at once. With `grows`, the change is more of the same, so the scene glides down to it.
 */
function useEndInView<T extends HTMLElement>(changes: DependencyList, grows = false) {
  const element = useRef<T>(null);
  const opened = useRef(false);
  useLayoutEffect(() => {
    const scene = element.current!;
    if (grows && opened.current) scene.scrollTo({ top: scene.scrollHeight, behavior: "smooth" });
    else scene.scrollTop = scene.scrollHeight;
    opened.current = true;
  }, changes);
  // The window changes its height with the screen. It is watched once, because a new watcher reports at once
  // and would end a glide where it began.
  useLayoutEffect(() => {
    const scene = element.current!;
    const observer = new ResizeObserver(() => { scene.scrollTop = scene.scrollHeight; });
    observer.observe(scene);
    return () => observer.disconnect();
  }, []);
  return element;
}

// An early review: the diff is there at once, then the agent's note, then its findings.
const arrival = [1200, 1500, 9000] as const;

/** The whole workspace: the findings on the left, the note about the pull request and the diff beside them. */
function Overview({ playback, demo, dispatch }: SceneProps) {
  const step = useLoop(arrival, playback);
  const review = shownReview(demo, 0);
  const [first, second] = worded(demo);
  const arrived = step === 2;

  return (
    <div className="scene-workspace" inert>
      <aside className="scene-nav">
        <ReviewFindingNavigation
          comments={arrived ? worded(demo) : []}
          reviewing={!arrived}
          activeCommentId={null}
          selectedIds={new Set(review.selected)}
          rejectedIds={new Set(review.rejected)}
          revisionMessages={{}}
          onSelect={() => {}}
        />
      </aside>
      <div className="scene-canvas">
        {step === 0
          ? <PrBriefingPending />
          : <PrBriefing briefing={briefing} people={people} reviewerLanguage={reviewerLanguage} collapsed onCollapsedChange={() => {}} />}
        <DiffSnippet
          file={retry}
          under={arrived ? {
            8: <Finding finding={second} review={review} dispatch={dispatch} />,
            9: <Finding finding={first} review={review} dispatch={dispatch} />,
          } : {}}
        />
      </div>
    </div>
  );
}

/** The note about the pull request, opened. */
function BriefingScene(_: SceneProps) {
  return (
    <div className="scene-canvas" inert>
      <PrBriefing briefing={briefing} people={people} reviewerLanguage={reviewerLanguage} collapsed={false} onCollapsedChange={() => {}} />
      <DiffSnippet file={retry} />
      <DiffSnippet file={config} />
    </div>
  );
}

/** One finding on its line: the comment for the author, and under it the explanation for the reviewer. */
function FindingScene({ demo, dispatch }: SceneProps) {
  const review = shownReview(demo, 0);
  const loop = worded(demo)[1];
  return (
    <div className="scene-canvas" inert>
      <DiffSnippet file={retry} rows={[2, 9]} under={{ 8: <Finding finding={loop} review={review} dispatch={dispatch} /> }} />
    </div>
  );
}

// The finding, the reviewer's question, and the agent's answer.
const conversation = [1800, 2600, 8000] as const;

/** A private discussion about a finding: it plays by itself, because this page has no agent to answer. */
function DiscussScene({ playback, demo, dispatch }: SceneProps) {
  const step = useLoop(conversation, playback);
  const review = shownReview(demo, 0);
  const finding = { ...worded(demo)[0], discussion: discussion.slice(0, step) };
  const canvas = useEndInView<HTMLDivElement>([step], true);
  return (
    <div className="scene-canvas" ref={canvas} inert>
      <DiffSnippet file={retry} rows={rowsEndingAt(retry, 9, 3)} under={{ 9: <Finding finding={finding} review={review} dispatch={dispatch} /> }} />
    </div>
  );
}

// The page decides one finding at a time and then holds the result.
const deciding = [1500, 1300, 1300, 6500] as const;
const decidedInOrder = ["S1", "S1", "S2", "S3"];

/** Every finding and what was decided about it. The visitor decides here, as in the real workspace. */
function DecideScene({ playback, demo, dispatch, onOpenPublish }: SceneProps) {
  // Once the visitor has decided something the scene is theirs: it stays on the finding it was showing.
  const step = useLoop(deciding, demo.touched && playback === "playing" ? "paused" : playback);
  const review = shownReview(demo, step);
  const all = worded(demo);
  const [picked, setPicked] = useState<string | null>(null);
  const active = all.find((finding) => finding.id === (picked ?? decidedInOrder[step])) ?? all[0];
  const file = files.find((candidate) => candidate.path === active.path) ?? retry;
  const canvas = useEndInView<HTMLDivElement>([active.id, review.selected.length, review.rejected.length]);

  return (
    <div className="scene-workspace scene-live">
      <aside className="scene-nav scene-decisions">
        <ReviewFindingNavigation
          comments={all}
          activeCommentId={active.id}
          selectedIds={new Set(review.selected)}
          rejectedIds={new Set(review.rejected)}
          revisionMessages={{}}
          onSelect={(finding) => setPicked(finding.id)}
        />
        <div className="review-actions-panel">
          <div className="selection-summary">
            <CheckCheck aria-hidden="true" size={17} />
            <span><strong>{review.selected.length}</strong> of {all.length} comments selected</span>
          </div>
          <button className="primary-button" type="button" onClick={onOpenPublish}>
            Review and publish
            <ArrowRight aria-hidden="true" size={16} />
          </button>
        </div>
      </aside>
      <div className="scene-canvas" ref={canvas}>
        <DiffSnippet
          file={file}
          rows={rowsEndingAt(file, active.line ?? 0, 3)}
          under={{ [active.line ?? 0]: <Finding key={active.id} finding={active} review={review} dispatch={dispatch} /> }}
        />
      </div>
    </div>
  );
}

const events: Array<{ value: ReviewEvent; label: string; describe: string }> = [
  { value: "COMMENT", label: "Comment", describe: "Submit feedback without a formal decision." },
  { value: "APPROVE", label: "Approve", describe: "Approve these pull request changes." },
  { value: "REQUEST_CHANGES", label: "Request changes", describe: "Block approval until issues are addressed." },
];

const outcomes: Record<ReviewEvent, { title: string; body: string; className: string; icon: ReactElement }> = {
  APPROVE: { title: "Pull request approved", body: "Your approval is now on GitHub.", className: "completion-approved", icon: <CheckCircle2 /> },
  REQUEST_CHANGES: { title: "Changes requested", body: "Your change request is now on GitHub.", className: "completion-changes-requested", icon: <OctagonAlert /> },
  COMMENT: { title: "Review comment published", body: "Your review comment is now on GitHub.", className: "completion-commented", icon: <MessageSquareText /> },
};

/** The last step: the exact review that would be posted, and the confirmation only the visitor can give. */
function PublishScene({ demo, dispatch }: SceneProps) {
  const review = shownReview(demo);
  const included = worded(demo).filter((finding) => review.selected.includes(finding.id));

  if (review.published) {
    const outcome = outcomes[review.event];
    return (
      <div className="scene-publish scene-published" role="status">
        <div className={`completion-icon ${outcome.className}`}>{outcome.icon}</div>
        <strong className="scene-published-title">{outcome.title}</strong>
        <p>{outcome.body}</p>
        <p className="scene-published-note">This is what the workspace says after a real review. Yours went nowhere: this page cannot publish.</p>
        <button className="secondary-button" type="button" onClick={() => dispatch({ type: "reset" })}>
          <RotateCcw aria-hidden="true" size={14} /> Review it again
        </button>
      </div>
    );
  }

  return (
    <div className="scene-publish">
      <div className="publish-dialog scene-dialog" role="group" aria-labelledby="demo-publish-title">
        <div className="dialog-heading">
          <div>
            <strong id="demo-publish-title" className="scene-dialog-title">Publish this review to GitHub?</strong>
            <p>Nothing is sent until you confirm the exact review below.</p>
          </div>
        </div>
        <div className="publish-content">
          <fieldset className="event-options">
            <legend>Review decision</legend>
            {events.map(({ value, label, describe }) => (
              <label key={value} className={`event-${value.toLowerCase()} ${review.event === value ? "event-selected" : ""}`}>
                <input
                  type="radio"
                  name="demo-review-event"
                  checked={review.event === value}
                  onChange={() => dispatch({ type: "event", event: value })}
                />
                <span><strong>{label}</strong><small>{describe}</small></span>
              </label>
            ))}
          </fieldset>
          <section className="publish-comments">
            <div className="section-title-row">
              <strong>Included comments</strong>
              <span>{included.length}</span>
            </div>
            <p className="private-content-note">
              <EyeOff aria-hidden="true" size={14} />
              Private {reviewerLanguage} explanations are excluded from this GitHub review.
            </p>
            <div className="publish-comment-list">
              {included.length === 0
                ? <p className="muted-copy">No inline or general comments are selected.</p>
                : included.map((finding) => (
                  <div className="publish-comment" key={finding.id}>
                    <div className="publish-comment-heading">
                      <SeverityBadge severity={finding.severity} />
                      <span className="comment-location">{finding.path}:{finding.line}</span>
                    </div>
                    <MarkdownText>{finding.body}</MarkdownText>
                  </div>
                ))}
            </div>
          </section>
        </div>
        <div className="dialog-footer">
          <label className="publish-confirmation">
            <input
              type="checkbox"
              checked={review.confirmed}
              onChange={(event) => dispatch({ type: "confirm", confirmed: event.target.checked })}
            />
            <CheckCircle2 aria-hidden="true" size={17} />
            I confirm that Reviewonator may publish this review to GitHub.
          </label>
          <button
            className="primary-button publish-button"
            type="button"
            disabled={!review.confirmed}
            onClick={() => dispatch({ type: "publish" })}
          >
            Publish review
            <Send aria-hidden="true" size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** The scenes of the window, one for each chapter of the page. `loops` says which of them move by themselves. */
export const scenes: Array<{ Scene: ComponentType<SceneProps>; loops: boolean }> = [
  { Scene: Overview, loops: true },
  { Scene: BriefingScene, loops: false },
  { Scene: FindingScene, loops: false },
  { Scene: DiscussScene, loops: true },
  { Scene: DecideScene, loops: true },
  { Scene: PublishScene, loops: false },
];
