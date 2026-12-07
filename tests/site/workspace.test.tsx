import { readFileSync } from "node:fs";
import { configure, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewDocument } from "../../src/domain/review";
import { loadSample, nothingWasSent, review, script, story } from "../../site/workspace/sample";
import { sceneNames, terminalLines } from "../../site/workspace/scenes";
import { openWorkspace, type News, type Workspace, type WorkspaceOptions } from "../../site/workspace/workspace";

// A scene is many steps of the real application, one after another, and a busy machine takes its time with them.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

let workspace: Workspace | undefined;
let asked: string[];
let news: News[];

beforeEach(() => {
  // The workspace renders by itself here, as in a browser, and the tests wait for what it shows.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  asked = [];
  news = [];
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : input.toString());
    return Promise.reject(new Error("This page has no network."));
  });
});

afterEach(() => {
  workspace?.close();
  workspace = undefined;
  // Nothing the workspace did went to a server.
  expect(asked).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.getElementById("reviewonator-preferences")?.remove();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.palette;
  window.location.hash = "";
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

/** Opens a scene with no pauses between its steps, so a test does not wait for them. */
function open(options: WorkspaceOptions): Workspace {
  const container = document.createElement("div");
  document.body.append(container);
  workspace = openWorkspace(container, { pace: 0, report: (item) => news.push(item), ...options });
  return workspace;
}

const findings = () => [...document.querySelectorAll(".finding-list button")];
/**
 * Waits for a part of the workspace by its place in the page. A search by role or label reads the whole page
 * again at every change of it, and a scene that plays changes it all the time.
 */
async function shown(selector: string): Promise<HTMLElement> {
  await waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
  return document.querySelector<HTMLElement>(selector)!;
}
/** Waits for the workspace's last screen, after a change request. */
async function published(): Promise<HTMLElement> {
  return within(await shown(".completion-screen")).getByRole("heading", { name: "Changes requested" });
}
const card = (id: string) => document.getElementById(`review-comment-${id}`)!;
const pointer = () => document.querySelector<HTMLElement>(".film-pointer")!;
/** A review as a session holds it after a scene: the session numbers the messages of a discussion itself. */
const withAnyMessageIds = (document: ReviewDocument) => ({
  ...document,
  comments: document.comments.map((comment) => comment.discussion
    ? { ...comment, discussion: comment.discussion.map((message) => ({ ...message, id: expect.any(String) })) }
    : comment),
});

describe("the workspace in the window of the page", () => {
  it("is Reviewonator itself, on the pull request of the screenshots", async () => {
    open({ scene: "hero", playback: "paused" });

    expect(await screen.findByRole("heading", { name: "Make payment retries resilient" })).toBeVisible();
    expect(screen.getByRole("link", { name: "View pull request on GitHub" })).toHaveAttribute("href", review.prUrl);
    expect(screen.getByRole("button", { name: "Review and publish" })).toBeEnabled();
    expect(findings()).toHaveLength(3);
  });

  it("shows the note about the pull request as the workspace shows the skill's notes: under headings", async () => {
    open({ scene: "hero", playback: "paused" });

    const note = (await screen.findByRole("button", { name: "About this PR" })).closest("section")!;
    expect(within(note).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent))
      .toEqual(["Ticket scope", "Changes", "Gaps against the ticket"]);
    expect(within(note).getByText(/The ticket asks to retry a payment after the provider times out/)).toBeVisible();
  });

  it("has a scene for every chapter of the page", () => {
    expect(sceneNames).toEqual(["hero", "start", "briefing", "discussion", "comment", "decisions", "publish"]);
  });
});

describe("the scenes", () => {
  it("open on a finding and the reviewer's discussion about it with the agent", async () => {
    open({ scene: "hero" });

    await waitFor(() => expect(findings().find((item) => item.textContent?.includes("S1"))).toHaveClass("active"));
    expect(within(card("S1")).getByText(script.question)).toBeVisible();
    expect(within(card("S1")).getByText(/^No\. Each retry calls/)).toBeVisible();
    // The explanation for the reviewer is in English, as all of the page is.
    expect(within(card("S1")).getByText(/Every attempt has to send the same idempotency key/)).toBeVisible();
    expect(within(card("S1")).getByText(/Private · English/)).toBeVisible();
  });

  it("start in a terminal, where the reviewer types the command, and Reviewonator opens while the agent still reads", async () => {
    const { session } = open({ scene: "start", playback: "paused" });
    const terminal = await screen.findByRole("img", { name: "A terminal with Claude Code" });
    const prompt = terminal.querySelector(".film-terminal-prompt")!;
    const said = () => [...terminal.querySelectorAll(".film-terminal-lines > *")].map((line) => line.textContent);
    // Nothing is typed yet, and nothing was said.
    expect(prompt).toHaveTextContent(/^\u276F\s*$/);
    expect(said()).toEqual([]);

    workspace!.play("playing");
    await waitFor(() => expect(terminal).not.toBeInTheDocument());
    // What the reviewer typed went up into the conversation, and Reviewonator's line came under it.
    expect(said()).toEqual([`\u276F ${terminalLines.command}`, `\u25CF ${terminalLines.ready}`]);
    expect(prompt).toHaveTextContent(/^\u276F\s*$/);
    expect(await screen.findByText("AI reviewing")).toBeVisible();
    expect(session().snapshot().reviewing).not.toBeNull();
    expect(session().review.comments).toEqual([]);
  });

  it("draw the terminal as Claude Code draws its screen: its name, the prompt between two lines, the hint under it", async () => {
    open({ scene: "start", playback: "paused" });
    const terminal = await screen.findByRole("img", { name: "A terminal with Claude Code" });
    const prompt = terminal.querySelector(".film-terminal-prompt")!;

    expect(terminal.querySelector(".film-terminal-head")).toHaveTextContent("Claude Code");
    expect(prompt.nextElementSibling).toHaveTextContent("? for shortcuts");
    // A line above the prompt and one under it, and none at its sides.
    expect(readFileSync("site/workspace/film.css", "utf8")).toMatch(/\.film-terminal-prompt \{[^}]*border-block:/);
    // The window keeps its height while the conversation grows, so the camera that looked at it once still has all of it.
    expect(readFileSync("site/workspace/film.css", "utf8")).toMatch(/\.film-terminal-screen \{[^}]*\bheight:/);
    // The workspace under the terminal has opened by now, so the test can close it.
    expect(await screen.findByText("AI reviewing")).toBeInTheDocument();
  });

  it("type /rr and the number of the pull request the window then shows, and print what Reviewonator prints", () => {
    // A number is enough: the agent finds the pull request with that number in the repository it works in.
    expect(terminalLines.command).toBe(`/rr ${loadSample().pullRequest.number}`);
    expect(review.prUrl).toMatch(new RegExp(`/pull/${loadSample().pullRequest.number}$`));
    expect(readFileSync("skills/rr/SKILL.md", "utf8")).toContain("`rr` is the short name of the `reviewonator` skill");
    // The line the command line prints when its page is open, with the address of the page after it.
    expect(readFileSync("src/cli.ts", "utf8")).toContain("`Reviewonator is ready at ${url}\\n`");
    expect(terminalLines.ready).toMatch(/^Reviewonator is ready at http:\/\/127\.0\.0\.1:\d+$/);
  });

  it("show the agent's note arriving while the review goes on", async () => {
    const { session } = open({ scene: "briefing" });

    await shown(".briefing-text");
    expect(await screen.findByRole("heading", { level: 3, name: "Gaps against the ticket" })).toBeVisible();
    expect(session().review.briefing).toEqual(review.briefing);
    expect(session().snapshot().reviewing).not.toBeNull();
  });

  it("turn the camera to the agent's note when the note is there to read", async () => {
    const noteWasThere: boolean[] = [];
    open({
      scene: "briefing",
      // Nothing waits between the steps of a scene that stands still.
      playback: "still",
      report: (item) => {
        if ("camera" in item && item.camera) noteWasThere.push(document.querySelector(".briefing-text") !== null);
      },
    });

    await waitFor(() => expect(noteWasThere).toEqual([true]));
  });

  it("ask the agent about a finding, and the agent answers and rewrites its comment", async () => {
    const { session } = open({ scene: "discussion", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(3));
    expect(session().review).toEqual(story.delivered);

    workspace!.play("playing");
    await waitFor(() => expect(within(card("S1")).getByText(/^No\. Each retry calls/)).toBeVisible());
    expect(within(card("S1")).getByText(script.question)).toBeVisible();
    expect(within(card("S1")).getByText(/Retrying without a stable idempotency key/)).toBeVisible();
    // The scene ends where the next one begins, and all of it went through the session.
    expect(session().review).toEqual(withAnyMessageIds(story.discussed));
  });

  it("write the reviewer's own comment on a line of the diff", async () => {
    const { session } = open({ scene: "comment" });

    await waitFor(() => expect(card("H1")).not.toBeNull());
    expect(within(card("H1")).getByText(script.ownComment.body)).toBeVisible();
    expect(screen.getByRole("tab", { name: /^Files/ })).toHaveAttribute("aria-selected", "true");
    expect(session().review).toEqual(story.commented);
  });

  it("decide on every comment: include, add to a finding and include it, reject", async () => {
    const { session } = open({ scene: "decisions" });

    await waitFor(() => expect(screen.getByText(/of 4 comments selected/)).toHaveTextContent("3 of 4 comments selected"));
    expect(screen.getByText("0 pending · 3 included · 1 rejected")).toBeInTheDocument();
    expect(within(card("S3")).getByRole("button", { name: "Rejected" })).toHaveAttribute("aria-pressed", "true");
    expect(within(card("H1")).getByRole("button", { name: "Included" })).toHaveAttribute("aria-pressed", "true");
    // What the reviewer wrote into the finding is in the session, marked as edited.
    const decided = story.decided.comments.map(({ included: _included, rejected: _rejected, ...comment }) => comment);
    expect(session().review.comments).toEqual(decided);
  });

  it("publish the review as it was decided, with the general comment and the reviewer's verdict", async () => {
    const { host } = open({ scene: "publish", playback: "paused" });
    await waitFor(() => expect(screen.getByText(/of 4 comments selected/)).toHaveTextContent("3 of 4 comments selected"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const chosen: string[] = [];
    const watch = (event: Event) => {
      if (event.target instanceof HTMLInputElement && event.target.type === "radio") chosen.push(event.target.closest("label")!.querySelector("strong")!.textContent!);
    };
    document.addEventListener("click", watch, true);
    workspace!.play("playing");
    expect(await published()).toBeVisible();
    document.removeEventListener("click", watch, true);
    // The dialog opens on what the agent recommends. The reviewer weighs a plain comment, and asks for changes.
    expect(chosen).toEqual(["Comment", "Request changes"]);
    expect(host().published).toEqual([{ event: "REQUEST_CHANGES", body: script.generalComment, comments: ["S1", "S2", "H1"] }]);
    // The workspace's own last screen says what the sample host did, and stays for it.
    expect(screen.getByRole("alert")).toHaveTextContent(nothingWasSent);
    expect(screen.queryByText(/This tab will close/)).not.toBeInTheDocument();
  });
});

describe("how a scene is played", () => {
  it("holds a scene where the visitor paused it", async () => {
    const { session } = open({ scene: "briefing", playback: "paused" });
    await screen.findByText("AI reviewing");
    await new Promise((done) => setTimeout(done, 60));
    expect(session().review.briefing).toBeUndefined();

    workspace!.play("playing");
    await waitFor(() => expect(session().review.briefing).toEqual(review.briefing));
  });

  it("shows a visitor who asked for less motion the end of a scene, and not the way to it", async () => {
    const { session } = open({ scene: "discussion", playback: "still" });
    // Until the scene is at its end, the stylesheet of the film keeps the workspace out of sight.
    expect(document.documentElement).toHaveAttribute("data-film-developing");
    expect(readFileSync("site/workspace/film.css", "utf8")).toMatch(/\[data-film-developing\] body \{ visibility: hidden; \}/);

    await waitFor(() => expect(session().review).toEqual(withAnyMessageIds(story.discussed)));
    await waitFor(() => expect(document.documentElement).not.toHaveAttribute("data-film-developing"));
    expect(pointer()).toHaveAttribute("data-still");
  });

  it("shows a scene that plays from its first moment", async () => {
    open({ scene: "discussion", playback: "paused" });

    await waitFor(() => expect(findings()).toHaveLength(3));
    expect(document.documentElement).not.toHaveAttribute("data-film-developing");
  });

  it("does not keep a visitor who asked for less motion waiting while the sample host publishes", () => {
    // A scene that plays shows the workspace waiting for the host: 900 milliseconds, here at three times the pace.
    expect(open({ scene: "publish", playback: "paused", pace: 3 }).host().pause).toBe(2_700);
    workspace!.close();

    expect(open({ scene: "publish", playback: "still", pace: 3 }).host().pause).toBe(0);
  });

  it("begins again, with a new session, when its turn comes again", async () => {
    const { session } = open({ scene: "comment" });
    const first = session();
    await waitFor(() => expect(card("H1")).not.toBeNull());

    workspace!.play("waiting");
    expect(session()).not.toBe(first);
    expect(session().review).toEqual(story.discussed);
    await waitFor(() => expect(card("H1")).toBeNull());

    workspace!.play("playing");
    await waitFor(() => expect(card("H1")).not.toBeNull());
  });

  it("has the contents of the files from the start, also in a window that waits out of view", async () => {
    // The test browser never says that something came into view, like a browser for a window that is cut away.
    open({ scene: "comment", playback: "paused" });

    expect(await screen.findByText("Expandable context")).toBeVisible();
    expect(screen.queryByText("Loading context")).not.toBeInTheDocument();
  });

  it("begins a scene when the diff has the contents of its files, so nothing moves away under the pointer", async () => {
    const drawn: boolean[] = [];
    const watch = () => drawn.push(document.querySelector(".context-ready") !== null && screen.queryByText("Loading context") === null);
    document.addEventListener("click", watch, true);
    try {
      open({ scene: "discussion" });
      await waitFor(() => expect(drawn.length).toBeGreaterThan(0));
      expect(drawn[0]).toBe(true);
    } finally {
      document.removeEventListener("click", watch, true);
    }
  });

  it("stops for good when it is closed, in the middle of a scene too", async () => {
    open({ scene: "discussion", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(3));
    workspace!.play("playing");
    workspace!.close();

    // Another workspace opens in the same page, and waits. Nothing of the first one acts on it.
    const { session } = open({ scene: "discussion", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(3));
    await new Promise((done) => setTimeout(done, 250));
    expect(screen.queryByLabelText("What do you want to discuss with the AI agent?")).not.toBeInTheDocument();
    expect(session().review).toEqual(story.delivered);
  });

  it("moves a pointer the visitor can follow to each control before it is pressed", async () => {
    open({ scene: "discussion", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(3));
    expect(pointer()).toHaveAttribute("aria-hidden", "true");
    const reached: string[] = [];
    const discuss = within(card("S1")).getByRole("button", { name: "Discuss with AI" });
    vi.spyOn(discuss, "getBoundingClientRect").mockReturnValue({ left: 300, top: 400, width: 120, height: 32 } as DOMRect);
    discuss.addEventListener("click", () => reached.push(pointer().style.transform));

    workspace!.play("playing");
    await waitFor(() => expect(reached).toEqual(["translate(360px, 416px)"]));
  });

  it("tells the page where the camera of the scene looks, and looks at all of the workspace when a scene begins again", async () => {
    open({ scene: "discussion", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(3));
    vi.spyOn(card("S1"), "getBoundingClientRect").mockReturnValue({ left: 280, top: 120, width: 860, height: 340 } as DOMRect);

    workspace!.play("playing");
    await waitFor(() => expect(news).toContainEqual({ camera: { left: 280, top: 120, width: 860, height: 340 } }));
    await waitFor(() => expect(news).toContainEqual({ ready: true }));

    workspace!.play("waiting");
    expect(news.at(-1)).toEqual({ camera: null });
  });

  it("scrolls only what is inside the workspace, never the page around it", async () => {
    // The browser's own way to bring something into view goes on through a frame, into the page that holds it.
    const throughTheFrame = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    open({ scene: "publish" });
    await published();

    // Stands in for the layout the test browser does not do: a list of 900 pixels in a room of 300.
    const list = document.body.appendChild(document.createElement("div"));
    const item = list.appendChild(document.createElement("p"));
    list.style.overflowY = "auto";
    Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 300 }, scrollTop: { value: 100 } });
    list.getBoundingClientRect = () => ({ top: 200, height: 300 }) as DOMRect;
    item.getBoundingClientRect = () => ({ top: 620, height: 60 }) as DOMRect;
    const scrolled = vi.spyOn(list, "scrollTo").mockImplementation(() => {});

    item.scrollIntoView({ block: "center" });
    // The item comes to the middle of its list: 120 pixels of room above it.
    expect(scrolled).toHaveBeenLastCalledWith({ top: 100 + 620 - 200 - 120, behavior: "instant" });
    // At the start it stands 70 pixels under the top, under a toolbar that stays there.
    item.scrollIntoView();
    expect(scrolled).toHaveBeenLastCalledWith({ top: 100 + 620 - 200 - 70, behavior: "instant" });
    expect(throughTheFrame).not.toHaveBeenCalled();
  });

  it("goes to a comment only when the diff has drawn it: until then the comment has no place in the page", async () => {
    // The diff draws its comments a moment after its lines, and a browser gives what is not drawn an empty box.
    let drawn = false;
    const box = (top: number, height: number, width = height && 800) =>
      ({ left: width && 300, top, right: width && 1100, bottom: top + height, width, height, x: width && 300, y: top }) as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.id !== "review-comment-S1" ? box(100, 40) : drawn ? box(1500, 300) : box(0, 0);
    });
    // Stands in for the layout the test browser does not do: a workspace 3000 pixels long in a window of 700.
    const page = document.documentElement;
    Object.defineProperties(page, { scrollHeight: { value: 3000, configurable: true }, clientHeight: { value: 700, configurable: true } });
    const scrolled = vi.spyOn(page, "scrollTo").mockImplementation(() => {});
    try {
      open({ scene: "hero", playback: "still" });
      await waitFor(() => expect(findings()[0]).toHaveAttribute("aria-current", "true"));
      await new Promise((done) => setTimeout(done, 300));
      expect(scrolled).not.toHaveBeenCalled();
      expect(news.filter((item) => "camera" in item && item.camera)).toEqual([]);

      drawn = true;
      await waitFor(() => expect(news.at(-1)).toEqual({ camera: { left: 300, top: 1500, width: 800, height: 300 } }));
      // The comment came to the start of the window, under the toolbar that stays there.
      expect(scrolled).toHaveBeenCalledWith({ top: 1500 - 70, behavior: "instant" });
    } finally {
      delete (page as { scrollHeight?: number }).scrollHeight;
      delete (page as { clientHeight?: number }).clientHeight;
    }
  });

  it("scrolls to what the reviewer presses next when that is further down the workspace, as on a narrow screen", async () => {
    open({ scene: "discussion", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(3));
    // Stands in for the layout the test browser does not do: a workspace 3000 pixels long in a window of 700,
    // with the first finding of the list 1500 pixels down.
    const page = document.documentElement;
    Object.defineProperties(page, { scrollHeight: { value: 3000, configurable: true }, clientHeight: { value: 700, configurable: true } });
    const scrolled = vi.spyOn(page, "scrollTo").mockImplementation(() => {});
    vi.spyOn(findings()[0], "getBoundingClientRect").mockReturnValue({ left: 20, top: 1500, bottom: 1540, width: 200, height: 40 } as DOMRect);
    try {
      workspace!.play("playing");
      // The finding comes to the middle of the window before the pointer goes to it.
      await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 1500 - (700 - 40) / 2, behavior: "instant" }));
    } finally {
      delete (page as { scrollHeight?: number }).scrollHeight;
      delete (page as { clientHeight?: number }).clientHeight;
    }
  });

  it("leaves the keyboard to the page around it: a field the workspace opens is marked, not focused", async () => {
    const outside = document.body.appendChild(document.createElement("button"));
    // In a frame, the browser's own way to give a field the cursor takes the keyboard from the page around it.
    const theBrowsersWay = vi.spyOn(HTMLElement.prototype, "focus");
    open({ scene: "discussion" });

    // The workspace puts the cursor into the reply field it opens under the agent's answer.
    await shown("#review-comment-S1 .finding-discussion-agent");
    const reply = await screen.findByLabelText("Reply to the AI agent");
    await waitFor(() => expect(reply).toHaveAttribute("data-film-focus"));
    expect(theBrowsersWay).not.toHaveBeenCalled();
    // One field has the cursor at a time, and the workspace is told that this one has it.
    expect(document.querySelectorAll("[data-film-focus]")).toHaveLength(1);
    expect(document.activeElement).toBe(reply);

    // A page that closes the workspace has its fields back as they were.
    workspace!.close();
    workspace = undefined;
    expect(document.querySelector("[data-film-focus]")).toBeNull();
    outside.focus();
    expect(theBrowsersWay).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(outside);
  });

  it("leaves the keyboard to the page around it when a dialog opens, and marks the field the reviewer writes in", async () => {
    // A dialog selects its first field as it opens, and in a browser a field that is selected takes the keyboard.
    const selectedTheBrowsersWay = vi.spyOn(HTMLInputElement.prototype, "select");
    const hadTheCursor: boolean[] = [];
    const labelsPressed: Element[] = [];
    const watchWriting = (event: Event) => {
      const field = event.target as Element;
      if (field.matches(".publish-body-field textarea")) hadTheCursor.push(field.hasAttribute("data-film-focus") && document.activeElement === field);
    };
    const watchPressing = (event: Event) => {
      if (event.target instanceof HTMLLabelElement) labelsPressed.push(event.target);
    };
    document.addEventListener("input", watchWriting, true);
    document.addEventListener("click", watchPressing, true);
    try {
      open({ scene: "publish" });
      await published();

      expect(selectedTheBrowsersWay).not.toHaveBeenCalled();
      // The reviewer clicked into the summary before writing it. The field had the cursor, and the dialog,
      // which gives the cursor back to itself when it finds it nowhere, knew that.
      expect(hadTheCursor).toEqual([true]);
      // A browser gives the keyboard to the field of a label that is pressed, so a choice is pressed itself.
      expect(labelsPressed).toEqual([]);
    } finally {
      document.removeEventListener("input", watchWriting, true);
      document.removeEventListener("click", watchPressing, true);
    }
  });

  it("draws the cursor only in a field one writes in, not on a choice or a tick box", async () => {
    open({ scene: "publish", playback: "paused" });
    await waitFor(() => expect(findings()).toHaveLength(4));
    const [choice, tick, line] = ["radio", "checkbox", "text"].map((type) => document.body.appendChild(Object.assign(document.createElement("input"), { type })));
    const area = document.body.appendChild(document.createElement("textarea"));
    const withTheCursor = () => [...document.querySelectorAll("[data-film-focus]")];

    area.focus();
    expect(withTheCursor()).toEqual([area]);
    choice.focus();
    expect(withTheCursor()).toEqual([]);
    line.focus();
    expect(withTheCursor()).toEqual([line]);
    tick.focus();
    expect(withTheCursor()).toEqual([]);
  });

  it("follows no link out of the page, however it is opened", async () => {
    open({ scene: "hero", playback: "paused" });
    const link = await screen.findByRole("link", { name: "View pull request on GitHub" });

    expect(fireEvent.click(link)).toBe(false);
    expect(fireEvent(link, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }))).toBe(false);
  });

  it("wears the colours the page around it wears, and changes them through the workspace's own switch", async () => {
    open({ scene: "hero", playback: "paused", appearance: { theme: "dark", palette: "slate" } });
    await screen.findByRole("heading", { name: "Make payment retries resilient" });
    expect(document.documentElement.dataset).toMatchObject({ theme: "dark", palette: "slate" });
    expect(within(screen.getByRole("group", { name: "Colour scheme" })).getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");

    workspace!.appear({ theme: "light", palette: "copper" });
    await waitFor(() => expect(document.documentElement.dataset).toMatchObject({ theme: "light", palette: "copper" }));
    expect(within(screen.getByRole("group", { name: "Colour scheme" })).getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
  });
});
