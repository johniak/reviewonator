import type { ReviewDocument } from "../../src/domain/review";
import { fileSectionId } from "../../web/components/DiffPanel";
import { agent, answered } from "./agent";
import { arrivingReview, emptyReview, loadSample, review, script, story } from "./sample";

/**
 * What a scene does at this moment: wait for its turn, play, hold where the visitor paused it, or show its end
 * and stay there, for a visitor who asked for less motion.
 */
export type Playback = "waiting" | "playing" | "paused" | "still";
export const playbacks: Playback[] = ["waiting", "playing", "paused", "still"];

type Find<T extends Element = HTMLElement> = () => T | null | undefined;

/** What a scene acts with: the pointer and the keys of a reviewer on the real workspace, and the agent on the other side. */
export type Hands = {
  agent: typeof agent;
  /** Waits for a part of the workspace to be in the page. */
  appears<T extends Element>(find: Find<T>): Promise<T>;
  /** Moves the pointer to a control and clicks it. */
  press(find: Find): Promise<void>;
  /** Moves the pointer to a field, clicks it, and writes after what it holds, a letter at a time. */
  type(find: Find<HTMLTextAreaElement>, text: string): Promise<void>;
  /** Moves the pointer over a part of the workspace, as a reviewer who reads it does. */
  hover(find: Find<Element>): Promise<void>;
  /** Scrolls a part of the workspace into view. */
  bring(find: Find<Element>, block?: ScrollLogicalPosition): Promise<void>;
  /** Turns the camera to a part of the workspace, as large as the window can show it, or back to all of it. */
  look(find: Find<Element> | null): Promise<void>;
  /** The terminal the review is started from, in the scene that has one. */
  terminal: {
    window: Find<Element>;
    /** Writes a command at the prompt, a letter at a time, and sends it. */
    enter(command: string): Promise<void>;
    /** Prints a line under the command. */
    print(line: string): Promise<void>;
    /** Leaves the screen to the workspace. */
    close(): Promise<void>;
  };
};

export type Scene = {
  /** The review the session opens with. */
  review: ReviewDocument;
  /** True for a session that opens before the agent has reviewed. */
  early?: boolean;
  /** True when the scene begins in the terminal, before there is a workspace to see. */
  terminal?: boolean;
  /** What happens, in order, each after a pause in milliseconds. */
  steps: Array<{ after: number; run: (hands: Hands) => Promise<unknown> }>;
};

/**
 * What the reviewer types to start a review, and what Reviewonator prints when its page is open. The number of
 * the pull request is enough: the agent finds the pull request with that number in the repository it works in.
 */
export const terminalLines = {
  command: `/rr ${loadSample().pullRequest.number}`,
  ready: "Reviewonator is ready at http://127.0.0.1:49971",
};

const one = <T extends HTMLElement>(selector: string): Find<T> => () => document.querySelector<T>(selector);
const tab = (label: string): Find => () =>
  [...document.querySelectorAll<HTMLElement>(".navigation-tabs [role=tab]")].find((item) => item.textContent?.startsWith(label));
const listed = (id: string): Find => () =>
  [...document.querySelectorAll<HTMLElement>(".finding-list button")].find((item) => item.querySelector("b")?.textContent === id);
const file = (path: string): Find => () =>
  [...document.querySelectorAll<HTMLElement>(".file-list button")].find((item) => item.textContent?.includes(path.split("/").at(-1)!));
/** A line of a file's diff. The diff keeps its lines in a document of its own. */
const line = (path: string, number: number): Find<Element> => () =>
  document.querySelector(`#${fileSectionId(path)} diffs-container`)?.shadowRoot?.querySelector(`[data-line="${number}"]`);
const card = (id: string) => `#review-comment-${id}`;
const within = <T extends HTMLElement>(id: string, selector: string) => one<T>(`${card(id)} ${selector}`);

/** Opens a comment from the list, keeps it in view, and turns the camera to it. */
const open = (id: string) => async ({ press, bring, look }: Hands) => {
  await press(listed(id));
  await bring(one(card(id)));
  await look(one(card(id)));
};

export const scenes = {
  // The first thing a visitor sees: a finding, and the reviewer's private discussion about it with the agent.
  hero: {
    review,
    steps: [
      // The finding stands at the top of the diff: the page opens with only the upper part of the window in view.
      {
        after: 900,
        run: async ({ press, bring, look }) => {
          await press(listed("S1"));
          await bring(one(card("S1")), "start");
          await look(one(card("S1")));
        },
      },
    ],
  },
  // The reviewer starts a review from the agent's prompt, and Reviewonator opens while the agent still reads.
  start: {
    review: emptyReview,
    early: true,
    terminal: true,
    steps: [
      { after: 300, run: ({ look, terminal }) => look(terminal.window) },
      { after: 500, run: ({ terminal }) => terminal.enter(terminalLines.command) },
      { after: 700, run: ({ terminal }) => terminal.print(terminalLines.ready) },
      { after: 900, run: async ({ look, terminal }) => { await look(null); await terminal.close(); } },
    ],
  },
  // The agent's note about the pull request arrives first.
  briefing: {
    review: emptyReview,
    early: true,
    steps: [
      { after: 1100, run: ({ agent }) => agent.deliver(arrivingReview.briefing, false) },
      // The camera turns to the note when the workspace has it.
      { after: 500, run: async ({ appears, look }) => { await appears(one(".briefing-text")); await look(one(".pr-briefing")); } },
      { after: 500, run: ({ hover }) => hover(one(".briefing-text")) },
    ],
  },
  // The reviewer asks about a finding. The agent answers under it and rewrites its comment.
  discussion: {
    review: story.delivered,
    steps: [
      { after: 700, run: open("S1") },
      { after: 600, run: ({ press }) => press(within("S1", ".revision-button")) },
      { after: 300, run: ({ type }) => type(one<HTMLTextAreaElement>("#finding-discussion-S1"), script.question) },
      { after: 300, run: ({ press }) => press(within("S1", ".finding-discussion-send")) },
      {
        after: 1700,
        run: async ({ agent }) => {
          const request = await agent.wait();
          if (request.status === "revision_requested") {
            await agent.respond(answered(request, script.answer, { S1: review.comments[0].body }));
          }
        },
      },
      // The finding has grown by the answer and the new wording, so it is brought into view again.
      {
        after: 200,
        run: async ({ appears, bring, look }) => {
          await appears(within("S1", ".finding-discussion-agent"));
          await bring(one(card("S1")));
          await look(one(card("S1")));
        },
      },
    ],
  },
  // The reviewer writes a comment of their own on a line of the diff.
  comment: {
    review: story.discussed,
    steps: [
      { after: 700, run: ({ press }) => press(tab("Files")) },
      { after: 400, run: ({ press }) => press(file(script.ownComment.path)) },
      { after: 400, run: ({ look }) => look(one(`#${fileSectionId(script.ownComment.path)}`)) },
      { after: 500, run: ({ hover }) => hover(line(script.ownComment.path, script.ownComment.line)) },
      { after: 300, run: ({ press }) => press(one(".diff-comment-trigger")) },
      { after: 300, run: ({ type }) => type(one<HTMLTextAreaElement>(".line-comment-draft textarea"), script.ownComment.body) },
      { after: 400, run: ({ press }) => press(one(".line-comment-draft-actions .secondary-button")) },
      { after: 300, run: async ({ appears, look }) => { await appears(one(card("H1"))); await look(one(`#${fileSectionId(script.ownComment.path)}`)); } },
    ],
  },
  // The reviewer decides on every comment: includes, rewrites, rejects.
  decisions: {
    review: story.commented,
    steps: [
      { after: 600, run: open("S1") },
      { after: 300, run: ({ press }) => press(within("S1", ".selection-button")) },
      { after: 600, run: open("S2") },
      { after: 300, run: ({ press }) => press(within("S2", "[aria-label='Edit comment']")) },
      { after: 300, run: ({ type }) => type(within<HTMLTextAreaElement>("S2", ".comment-editor textarea"), script.addedSentence) },
      { after: 300, run: ({ press }) => press(within("S2", ".comment-editor [type=submit]")) },
      { after: 400, run: ({ press }) => press(within("S2", ".selection-button")) },
      { after: 600, run: open("S3") },
      { after: 300, run: ({ press }) => press(within("S3", ".rejection-button")) },
      { after: 600, run: open("H1") },
      { after: 300, run: ({ press }) => press(within("H1", ".selection-button")) },
      // The list of the comments, each with what was decided about it.
      { after: 700, run: ({ look }) => look(one(".finding-list")) },
    ],
  },
  // The reviewer reads what goes out, writes the general comment, says what they think, and confirms.
  publish: {
    review: story.decided,
    steps: [
      { after: 800, run: ({ press }) => press(one(".review-actions-panel .primary-button")) },
      { after: 300, run: ({ look }) => look(one(".publish-comments")) },
      { after: 400, run: ({ hover }) => hover(one(".publish-comment:first-child")) },
      { after: 900, run: ({ hover }) => hover(one(".publish-comment:last-child")) },
      { after: 700, run: ({ look }) => look(one(".publish-body-field")) },
      { after: 200, run: ({ type }) => type(one<HTMLTextAreaElement>(".publish-body-field textarea"), script.generalComment) },
      { after: 500, run: ({ look }) => look(one(".event-options")) },
      // The dialog opens on what the agent recommends. The reviewer weighs a plain comment, and asks for changes.
      { after: 300, run: ({ press }) => press(one(".event-options .event-comment")) },
      { after: 900, run: ({ press }) => press(one(".event-options .event-request_changes")) },
      { after: 500, run: ({ look }) => look(one(".publish-dialog .dialog-footer")) },
      { after: 200, run: ({ press }) => press(one(".publish-confirmation input")) },
      { after: 500, run: ({ press }) => press(one(".publish-button")) },
      // The workspace's own last screen, with what the sample host says under its heading.
      { after: 0, run: async ({ appears, look }) => { await appears(one(".completion-screen")); await look(one(".completion-warning")); } },
    ],
  },
} satisfies Record<string, Scene>;

export type SceneName = keyof typeof scenes;
export const sceneNames = Object.keys(scenes) as SceneName[];
