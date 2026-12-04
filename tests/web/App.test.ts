import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PullRequest } from "../../src/domain/pull-request";
import type { PublishRequest, ReviewComment } from "../../src/domain/review";
import type { LoadedPullRequest, PublishedReview, ReviewHost } from "../../src/host/review-host";
import { createApp } from "../../src/server/app";
import { FilePreferenceStore } from "../../src/server/preferences";
import { ReviewSession } from "../../src/server/session";
import { App, buildPublishBody, CompletionScreen } from "../../web/App";
import { discussion, patch, pullRequest, review, userThread } from "../fixtures";
import { closePage, indexHtml, openPage } from "./page";

class AppGateway implements ReviewHost {
  readonly name: string = "GitHub";
  async verifyPrerequisites() {}
  viewedCalls: Array<{ path: string; viewed: boolean }> = [];
  viewedError?: Error;

  async loadPullRequest(): Promise<LoadedPullRequest> { return { pullRequest, patch, discussion, viewedFiles: [] }; }
  async getHeadSha() { return pullRequest.headRefOid; }
  fileUrl(_pr: PullRequest, path: string) { return `https://github.com/acme/widgets/blob/head-sha/${path}`; }
  commitUrl(_pr: PullRequest, oid: string) { return `https://github.com/acme/widgets/commit/${oid}`; }
  async loadFileContext() { return { oldContent: "export function answer() {\n  return 41;\n}", newContent: "export function answer() {\n  const answer = 42;\n  return answer;\n}" }; }
  async publishReview(_pr: PullRequest, _request: PublishRequest, _comments: ReviewComment[]): Promise<PublishedReview> {
    return { id: 1, url: "https://github.com/acme/widgets/pull/42#review-1", state: "COMMENTED" };
  }
  async setFileViewed(_pr: PullRequest, path: string, viewed: boolean) {
    if (this.viewedError) throw this.viewedError;
    this.viewedCalls.push({ path, viewed });
  }
}

function serveSession(session: ReviewSession, preferences?: FilePreferenceStore) {
  const serverApp = createApp({ html: indexHtml, favicon: "<svg></svg>", token: "secret", session, preferences });
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const value = input instanceof Request ? input.url : input.toString();
    const url = new URL(value, "http://reviewonator.local");
    return serverApp.request(`${url.pathname}${url.search}`, init);
  });
  window.location.hash = "secret";
  return serverApp;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.location.hash = "";
  closePage();
});

describe("navigation panel layout", () => {
  const styles = readFileSync("web/styles.css", "utf8");
  /** The declarations of a rule outside every media query. */
  function rule(selector: string): string | undefined {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return styles.match(new RegExp(`\\n${escaped} \\{([^}]*)\\}`))?.[1];
  }

  it("sizes every navigation list to the panel instead of its longest entry", () => {
    expect(rule(".file-list, .my-comment-list, .finding-list, .commit-list")).toContain("grid-template-columns: minmax(0, 1fr)");
  });

  it("gives the open tab the height of the panel under the tabs", () => {
    expect(rule(".navigation-panel")).toContain("grid-template-rows: auto minmax(0, 1fr)");
  });

  it("shares the height of a tab between its sections instead of scrolling them as one page", () => {
    expect(rule(".navigation-tabpanel")).toContain("grid-auto-rows: minmax(0, max-content)");
  });

  it("scrolls each list of the panel on its own, under a heading that stays in view", () => {
    expect(rule(".navigation-section > :is(.file-list, .my-comment-list, .finding-list, .commit-list)")).toContain("overflow-y: auto");
  });

  it("takes a folded list out of the layout, although every list sets its own display", () => {
    expect(rule("[hidden]")).toContain("display: none !important");
  });
});

describe("GitHub review body", () => {
  it("includes canonical general comments without private reviewer explanations", () => {
    const body = buildPublishBody(review.summary, review.comments);

    expect(body).toContain(review.comments[1].body);
    expect(body).not.toContain(review.comments[1].reviewerExplanation);
  });

  it("builds a general-comments body without requiring a summary", () => {
    expect(buildPublishBody("", [review.comments[1]])).toBe(
      `### General comments\n\n- **Warning:** ${review.comments[1].body}`,
    );
  });

  it("starts with every proposed comment pending and no implicit rejection", async () => {
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";

    render(createElement(App));

    await waitFor(() => expect(
      document.querySelector<HTMLImageElement>(".brand-mark")?.getAttribute("src"),
    ).toMatch(/mark-light\.png$/));
    expect(await screen.findByText((_content, element) => Boolean(
      element?.classList.contains("selection-summary")
      && element.textContent?.replace(/\s+/g, " ").includes("0 of 2 comments selected") === true
    ))).toBeVisible();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Include" })).toHaveLength(2));
    expect(screen.getAllByRole("button", { name: "Reject" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Bug Pending S1/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /Warning Pending G1/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Comments 2" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "Open src/example.ts" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Files 1" }));
    expect(screen.getByRole("button", { name: "Open src/example.ts" })).toHaveTextContent("example.ts");
    expect(screen.getByRole("button", { name: "Open src/example.ts" })).toHaveTextContent("src");
    expect(screen.queryByRole("button", { name: /Bug Pending S1/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View pull request on GitHub" })).toHaveAttribute(
      "href",
      pullRequest.url,
    );
    expect(screen.getByRole("tab", { name: "PR discussion 3" })).toBeVisible();
  });

  it("says on a file in the navigation how many findings wait in it", async () => {
    serveSession(new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion));

    render(createElement(App));

    expect(await screen.findByText("2 pending · 0 included · 0 rejected")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Files 1" }));
    expect(screen.getByRole("button", { name: "Open src/example.ts" })).toHaveAccessibleDescription("1 finding");
  });

  it("opens the left panel on the files when the review has no comments to show", async () => {
    serveSession(new ReviewSession(pullRequest, patch, { ...review, comments: [] }, new AppGateway(), discussion));

    render(createElement(App));

    expect(await screen.findByRole("tab", { name: "Files 1" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Open src/example.ts" })).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "Review findings" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Comments 0" }));

    expect(screen.getByRole("navigation", { name: "Review findings" })).toHaveTextContent("No actionable findings.");
    expect(screen.queryByRole("button", { name: "Open src/example.ts" })).not.toBeInTheDocument();
  });

  it("opens the left panel on the comments when the only ones are the reviewer's own", async () => {
    serveSession(new ReviewSession(
      pullRequest,
      patch,
      { ...review, comments: [], userThreads: [userThread] },
      new AppGateway(),
      discussion,
    ));

    render(createElement(App));

    expect(await screen.findByRole("tab", { name: "Comments 1" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("navigation", { name: "My comments" })).toBeVisible();
  });

  it("keeps the commits folded under their count until they are asked for", async () => {
    serveSession(new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion));

    render(createElement(App));

    fireEvent.click(await screen.findByRole("tab", { name: "Files 1" }));
    const commits = screen.getByRole("button", { name: "Commits" });
    expect(commits).toHaveAttribute("aria-expanded", "false");
    expect(commits.closest(".panel-section-heading")?.querySelector("strong")).toHaveTextContent(/^1$/);
    expect(screen.queryByRole("link", { name: /Return the correct answer/ })).not.toBeInTheDocument();

    fireEvent.click(commits);

    expect(commits).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: /Return the correct answer/ }))
      .toHaveAttribute("href", "https://github.com/acme/widgets/commit/head-sha");
  });

  it("shows the update notice from the server and dismisses it", async () => {
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion);
    const dismissed: string[] = [];
    const serverApp = createApp({
      html: "<html></html>",
      favicon: "<svg></svg>",
      token: "secret",
      session,
      updates: {
        notice: async () => (dismissed.length ? null : {
          current: "0.7.0",
          latest: "0.8.0",
          releaseUrl: "https://github.com/johniak/reviewonator/releases/tag/v0.8.0",
        }),
        dismiss: async (version) => { dismissed.push(version); },
      },
    });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";

    render(createElement(App));

    expect(await screen.findByText(/Reviewonator 0\.8\.0 is available/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));

    expect(screen.queryByText(/Reviewonator 0\.8\.0 is available/)).toBeNull();
    await waitFor(() => expect(dismissed).toEqual(["0.8.0"]));
  });

  it("shows the private briefing above the diff instead of in the review panel", async () => {
    const briefed = {
      ...review,
      briefing: { ticket: { key: "ACME-142" }, text: "Ticket prosi o ponawianie płatności. PR je dodaje." },
    };
    serveSession(new ReviewSession(pullRequest, patch, briefed, new AppGateway(), discussion));

    render(createElement(App));

    const briefing = await screen.findByRole("region", { name: "About this PR" });
    expect(briefing).toHaveTextContent("Ticket prosi o ponawianie płatności. PR je dodaje.");
    expect(briefing).toHaveTextContent("Private · Polish");
    expect(briefing).toHaveTextContent("PR by octocat");
    expect(briefing.closest(".review-canvas")).not.toBeNull();
    expect(briefing.compareDocumentPosition(screen.getByLabelText("Diff view mode")))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("remembers a collapsed briefing for this pull request on the next run", async () => {
    const preferences = new FilePreferenceStore({
      REVIEWONATOR_STATE_DIR: await mkdtemp(join(tmpdir(), "reviewonator-briefing-preferences-")),
    });
    const briefed = { ...review, briefing: { text: "PR zmienia nazwę zadania." } };
    await openPage(serveSession(new ReviewSession(pullRequest, patch, briefed, new AppGateway(), discussion), preferences));
    render(createElement(App));

    fireEvent.click(await screen.findByRole("button", { name: "About this PR" }));

    expect(screen.queryByText("PR zmienia nazwę zadania.")).not.toBeInTheDocument();
    await waitFor(async () => expect((await preferences.read()).collapsedBriefings).toEqual([review.prUrl]));

    cleanup();
    await openPage(serveSession(new ReviewSession(pullRequest, patch, briefed, new AppGateway(), discussion), preferences));
    render(createElement(App));

    expect(await screen.findByRole("button", { name: "About this PR" })).toHaveAttribute("aria-expanded", "false");
  });

  it("leaves the briefing out for reviews written before it existed", async () => {
    serveSession(new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion));

    render(createElement(App));

    await screen.findByRole("heading", { name: "Review summary" });
    expect(screen.queryByRole("region", { name: "About this PR" })).not.toBeInTheDocument();
  });

  it("offers no Viewed checkbox, count, or mark on a host that cannot mark files as viewed", async () => {
    const gateway: ReviewHost = Object.assign(new AppGateway(), { name: "Tiny Git", setFileViewed: undefined });
    serveSession(new ReviewSession(pullRequest, patch, review, gateway, discussion));

    render(createElement(App));

    fireEvent.click(await screen.findByRole("tab", { name: "Files 1" }));
    const file = screen.getByRole("button", { name: "Open src/example.ts" });
    await waitFor(() => expect(document.querySelector(".diff-surface")).not.toBeNull());
    expect(screen.queryByRole("checkbox", { name: "Viewed" })).not.toBeInTheDocument();
    expect(screen.queryByText(/viewed/i)).not.toBeInTheDocument();
    expect(file.querySelector(".file-viewed-mark")).toBeNull();
    expect(screen.getByText("Files changed").closest(".panel-section-heading")?.querySelector("strong")).toHaveTextContent(/^1$/);
  });

  it("collapses files viewed on GitHub and keeps the Viewed checkbox in sync", async () => {
    const gateway = new AppGateway();
    const session = new ReviewSession(pullRequest, patch, review, gateway, discussion, false, ["src/example.ts"]);
    serveSession(session);

    render(createElement(App));

    const viewed = await screen.findByRole("checkbox", { name: "Viewed" });
    expect(viewed).toBeChecked();
    fireEvent.click(screen.getByRole("tab", { name: "Files 1" }));
    expect(screen.getByText("1 / 1 viewed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open src/example.ts" })).toHaveClass("viewed");
    expect(document.querySelector(".diff-surface")).toBeNull();

    const toggle = screen.getByRole("button", { name: "src/example.ts", expanded: false });
    fireEvent.click(toggle);
    expect(document.querySelector(".diff-surface")).not.toBeNull();
    expect(viewed).toBeChecked();

    fireEvent.click(viewed);
    await waitFor(() => expect(gateway.viewedCalls).toEqual([{ path: "src/example.ts", viewed: false }]));
    expect(viewed).not.toBeChecked();
    expect(screen.getByText("0 / 1 viewed")).toBeVisible();
    expect(screen.getByRole("button", { name: "Open src/example.ts" })).not.toHaveClass("viewed");

    fireEvent.click(viewed);
    await waitFor(() => expect(gateway.viewedCalls).toHaveLength(2));
    expect(gateway.viewedCalls[1]).toEqual({ path: "src/example.ts", viewed: true });
    expect(document.querySelector(".diff-surface")).toBeNull();
    expect(screen.getByRole("button", { name: "src/example.ts", expanded: false })).toBeVisible();
  });

  it("restores the Viewed checkbox and explains why when GitHub rejects the change", async () => {
    const gateway = new AppGateway();
    gateway.viewedError = new Error("GitHub said no.");
    serveSession(new ReviewSession(pullRequest, patch, review, gateway, discussion));

    render(createElement(App));

    const viewed = await screen.findByRole("checkbox", { name: "Viewed" });
    fireEvent.click(viewed);

    expect(await screen.findByText(/GitHub said no\./)).toBeVisible();
    expect(viewed).not.toBeChecked();
    expect(document.querySelector(".diff-surface")).not.toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Files 1" }));
    expect(screen.getByText("0 / 1 viewed")).toBeVisible();
  });

  it("restores carried decisions and returns the remaining decisions with revision feedback", async () => {
    const carriedReview = {
      ...review,
      comments: [{ ...review.comments[0], included: true }, { ...review.comments[1], rejected: true }],
    };
    const session = new ReviewSession(pullRequest, patch, carriedReview, new AppGateway(), discussion);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";

    render(createElement(App));

    expect(await screen.findByText((_content, element) => Boolean(
      element?.classList.contains("selection-summary")
      && element.textContent?.replace(/\s+/g, " ").includes("1 of 2 comments selected") === true
    ))).toBeVisible();
    expect(screen.getByRole("button", { name: /Bug Included S1 src\/example\.ts:2/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /Warning Rejected G1 General comment/ })).toBeVisible();

    fireEvent.click(screen.getAllByRole("button", { name: "Discuss with AI" })[1]);
    fireEvent.change(screen.getByPlaceholderText("Explain what seems wrong, unclear, or worth checking…"), {
      target: { value: "Make the test recommendation concrete." },
    });
    expect(screen.getByRole("button", { name: /Warning Reply queued G1 General comment/ })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send 1 request to AI agent" }));

    await expect(session.waitForResult()).resolves.toMatchObject({
      status: "revision_requested",
      selectedCommentIds: ["S1"],
      rejectedCommentIds: [],
      requests: [{ commentId: "G1", message: "Make the test recommendation concrete." }],
    });
  });

  it("shows existing conversation, review, and inline comments in the discussion tab", async () => {
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));

    fireEvent.click(await screen.findByRole("tab", { name: "PR discussion 3" }));

    expect(screen.getByRole("heading", { name: "Existing discussion" })).toBeVisible();
    expect(screen.getByText("maintainer")).toBeVisible();
    expect(screen.getByText("regression test")).toBeVisible();
    expect(screen.getByText("Requested changes")).toBeVisible();
    expect(screen.getByRole("button", { name: "src/example.ts:2" })).toBeVisible();
    expect(screen.getAllByRole("link", { name: /Open .* comment on GitHub/ })).toHaveLength(3);
  });

  it("shows user discussions separately and returns a follow-up reply to the agent", async () => {
    const session = new ReviewSession(
      pullRequest,
      patch,
      { ...review, userThreads: [userThread] },
      new AppGateway(),
      discussion,
    );
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));

    expect(await screen.findByRole("navigation", { name: "My comments" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Needs your reply.*src\/example\.ts:2/ })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Reply to the AI agent"), {
      target: { value: "The closure supplies the value, so please check that path." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send 1 request to AI agent" }));

    await expect(session.waitForResult()).resolves.toMatchObject({
      status: "revision_requested",
      threadReplies: [{
        threadId: "U1",
        message: "The closure supplies the value, so please check that path.",
      }],
      dismissedThreads: [],
    });
  });

  it("keeps the live workspace open while the agent handles a reply", async () => {
    const session = new ReviewSession(
      pullRequest,
      patch,
      { ...review, userThreads: [userThread] },
      new AppGateway(),
      discussion,
      true,
    );
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));

    expect(await screen.findByText("Live")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Reply to the AI agent"), {
      target: { value: "The closure still accepts outside state. Please check it." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send 1 request to AI agent" }));

    expect(await screen.findByText("AI working")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Revision requested" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Waiting for agent").length).toBeGreaterThan(0);
    await expect(session.waitForAgentRequest()).resolves.toMatchObject({
      status: "revision_requested",
      threadReplies: [{ threadId: "U1" }],
    });
    session.cancel();
  });

  it("keeps the draft discussion text when the colour theme changes", async () => {
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));

    await screen.findByRole("heading", { name: pullRequest.title });
    fireEvent.click(screen.getAllByRole("button", { name: "Discuss with AI" })[0]);
    fireEvent.change(screen.getByLabelText("What do you want to discuss with the AI agent?"), {
      target: { value: "Keep me across the theme switch" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.querySelector<HTMLImageElement>(".brand-mark")?.getAttribute("src")).toMatch(/mark-dark\.png$/);
    expect(screen.getByLabelText("What do you want to discuss with the AI agent?")).toHaveValue("Keep me across the theme switch");
    fireEvent.click(screen.getByRole("button", { name: "System" }));
    session.cancel();
  });

  it("updates a finding discussion live without closing the workspace", async () => {
    let emitSessionUpdate: (() => void) | undefined;
    class TestEventSource {
      onerror: (() => void) | null = null;
      addEventListener(type: string, listener: EventListener) {
        if (type === "session") emitSessionUpdate = () => listener(new Event("session"));
      }
      close() {}
    }
    vi.stubGlobal("EventSource", TestEventSource);
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion, true);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));

    await screen.findByText("Live");
    fireEvent.click(screen.getAllByRole("button", { name: "Discuss with AI" })[0]);
    fireEvent.change(screen.getByLabelText("What do you want to discuss with the AI agent?"), {
      target: { value: "Did you check the closure caller?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send to AI" }));

    await waitFor(() => expect(screen.getByLabelText("Discussion about finding S1"))
      .toHaveTextContent("Did you check the closure caller?"));
    expect(screen.getByRole("button", { name: "Waiting for AI" })).toBeDisabled();
    await expect(session.waitForAgentRequest()).resolves.toMatchObject({
      requests: [{ commentId: "S1", message: "Did you check the closure caller?" }],
      newThreads: [],
      threadReplies: [],
      dismissedThreads: [],
    });
    session.respond({
      ...session.review,
      comments: session.review.comments.map((comment) => comment.id === "S1" ? {
        ...comment,
        discussion: [...(comment.discussion ?? []), {
          id: "S1-D2",
          author: "agent" as const,
          body: "Yes. I checked it and the finding still applies.",
        }],
      } : comment),
    });
    emitSessionUpdate?.();

    expect(await screen.findByText("Yes. I checked it and the finding still applies.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Continue discussion" })).toBeEnabled();
    session.cancel();
  });

  it("sends one line comment from its own card and keeps other pending messages", async () => {
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion, true);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));
    await screen.findByText("Live");
    fireEvent.click(screen.getAllByRole("button", { name: "Discuss with AI" })[0]);
    fireEvent.change(screen.getByLabelText("What do you want to discuss with the AI agent?"), {
      target: { value: "Keep this for later" },
    });

    const addedLine = [...document.querySelector("diffs-container")!.shadowRoot!.querySelectorAll("[data-line='3']")][0];
    addedLine.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, pointerType: "mouse" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a comment to this line" }));
    const draft = await screen.findByRole("region", { name: "Your comment for src/example.ts line 3" });
    fireEvent.change(within(draft).getByRole("textbox"), { target: { value: "This branch skips validation." } });
    fireEvent.click(within(draft).getByRole("button", { name: "Send to AI" }));

    await expect(session.waitForAgentRequest()).resolves.toMatchObject({
      requests: [],
      newThreads: [{ path: "src/example.ts", line: 3, side: "RIGHT", message: "This branch skips validation." }],
      threadReplies: [],
      dismissedThreads: [],
    });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Your comment for src/example.ts line 3" })).toBeNull());
    expect((await screen.findByText("Your discussion")).closest("article"))
      .toHaveTextContent("This branch skips validation.");
    expect(screen.getByLabelText("What do you want to discuss with the AI agent?")).toHaveValue("Keep this for later");
    session.cancel();
  });

  it("sends one discussion reply on Enter and keeps other pending messages", async () => {
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
    const session = new ReviewSession(
      pullRequest,
      patch,
      { ...review, userThreads: [userThread] },
      new AppGateway(),
      discussion,
      true,
    );
    serveSession(session);
    render(createElement(App));
    await screen.findByText("Live");
    fireEvent.click(screen.getAllByRole("button", { name: "Discuss with AI" })[0]);
    fireEvent.change(screen.getByLabelText("What do you want to discuss with the AI agent?"), {
      target: { value: "Keep this for later" },
    });

    const reply = screen.getByLabelText("Reply to the AI agent");
    fireEvent.change(reply, { target: { value: "The closure supplies the value." } });
    fireEvent.keyDown(reply, { key: "Enter" });

    await expect(session.waitForAgentRequest()).resolves.toMatchObject({
      requests: [],
      newThreads: [],
      threadReplies: [{ threadId: "U1", message: "The closure supplies the value." }],
      dismissedThreads: [],
    });
    expect(screen.getByLabelText("What do you want to discuss with the AI agent?")).toHaveValue("Keep this for later");
    session.cancel();
  });

  async function liveApp(prepare?: (session: ReviewSession) => void) {
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion, true);
    prepare?.(session);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));
    await screen.findByText("Live");
    return session;
  }

  it("edits a finding by hand and keeps the new wording in the session", async () => {
    const session = await liveApp();
    const card = screen.getByText(review.comments[0].body).closest("article")!;

    fireEvent.click(within(card).getByRole("button", { name: "Edit comment" }));
    fireEvent.change(within(card).getByRole("textbox", { name: "Public comment" }), {
      target: { value: "Take the value from the caller." },
    });
    fireEvent.click(within(card).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(session.review.comments.find(({ id }) => id === "S1"))
      .toMatchObject({ body: "Take the value from the caller.", edited: true }));
    expect(await within(card).findByText("Edited")).toBeVisible();
    session.cancel();
  });

  it("deletes a hand-written comment and drops it from the selection", async () => {
    const session = await liveApp((current) => current.addUserComment({
      path: "src/example.ts",
      line: 2,
      side: "LEFT",
      body: "Keep the old constant for now.",
    }));
    const card = screen.getByText("Keep the old constant for now.").closest("article")!;
    fireEvent.click(within(card).getByRole("button", { name: "Include" }));
    fireEvent.click(within(card).getByRole("button", { name: "Delete comment" }));
    await waitFor(() => expect(screen.queryByText("Keep the old constant for now.")).toBeNull());
    expect(session.review.comments.map(({ id }) => id)).not.toContain("H1");

    fireEvent.click(screen.getAllByRole("button", { name: "Discuss with AI" })[0]);
    fireEvent.change(screen.getByLabelText("What do you want to discuss with the AI agent?"), {
      target: { value: "Is this right?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send to AI" }));
    await expect(session.waitForAgentRequest()).resolves.toMatchObject({ selectedCommentIds: [] });
    session.cancel();
  });

  async function liveAppWithDraft(line: number) {
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
    const session = new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion, true);
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));
    await screen.findByText("Live");
    const target = [...document.querySelector("diffs-container")!.shadowRoot!.querySelectorAll(`[data-line='${line}']`)][0];
    target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, pointerType: "mouse" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a comment to this line" }));
    const draft = await screen.findByRole("region", { name: `Your comment for src/example.ts line ${line}` });
    return { session, draft };
  }

  it("describes the line comment button without promising an AI review", async () => {
    const session = await liveApp();

    expect(screen.getByRole("button", { name: "Add a comment to this line" })).toHaveAttribute("title", "Comment on this line");
    session.cancel();
  });

  it("adds a hand-written comment from the line draft without the AI agent", async () => {
    const { session, draft } = await liveAppWithDraft(3);
    fireEvent.change(within(draft).getByRole("textbox"), { target: { value: "Rename this before release." } });
    fireEvent.click(within(draft).getByRole("button", { name: "Add comment" }));

    await waitFor(() => expect(screen.queryByRole("region", { name: "Your comment for src/example.ts line 3" })).toBeNull());
    expect(session.review.comments.find(({ id }) => id === "H1"))
      .toMatchObject({ author: "user", path: "src/example.ts", line: 3, side: "RIGHT", body: "Rename this before release." });
    expect(session.snapshot().agentPending).toBe(false);
    const card = (await screen.findByText("Rename this before release.")).closest("article")!;
    expect(within(card).getByRole("button", { name: "Include" })).toHaveAttribute("aria-pressed", "false");
    session.cancel();
  });

  it("keeps the draft when the server rejects the hand-written comment", async () => {
    const { session, draft } = await liveAppWithDraft(3);
    fireEvent.change(within(draft).getByRole("textbox"), { target: { value: "Rename this before release." } });
    session.cancel();
    fireEvent.click(within(draft).getByRole("button", { name: "Add comment" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This review session is no longer open.");
    expect(within(screen.getByRole("region", { name: "Your comment for src/example.ts line 3" })).getByRole("textbox"))
      .toHaveValue("Rename this before release.");
  });

  it("lets the user dismiss their discussion with a reason", async () => {
    const session = new ReviewSession(
      pullRequest,
      patch,
      { ...review, userThreads: [userThread] },
      new AppGateway(),
      discussion,
    );
    const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
      const value = input instanceof Request ? input.url : input.toString();
      const url = new URL(value, "http://reviewonator.local");
      return serverApp.request(`${url.pathname}${url.search}`, init);
    });
    window.location.hash = "secret";
    render(createElement(App));

    await screen.findByRole("navigation", { name: "My comments" });
    fireEvent.click(screen.getByRole("button", { name: "Dismiss discussion" }));
    fireEvent.change(screen.getByLabelText("Why are you dismissing this discussion?"), {
      target: { value: "The agent is right; this function has no input contract." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send 1 request to AI agent" }));

    await expect(session.waitForResult()).resolves.toMatchObject({
      status: "revision_requested",
      threadReplies: [],
      dismissedThreads: [{
        threadId: "U1",
        reason: "The agent is right; this function has no input contract.",
      }],
    });
  });
});

describe("completion screen", () => {
  it.each([
    [{ type: "published", url: "https://example.test/review", event: "APPROVE" } as const, "Pull request approved", "completion-approved"],
    [{ type: "published", url: "https://example.test/review", event: "REQUEST_CHANGES" } as const, "Changes requested", "completion-changes-requested"],
    [{ type: "published", url: "https://example.test/review", event: "COMMENT" } as const, "Review comment published", "completion-commented"],
    [{ type: "revision" } as const, "Revision requested", "completion-revision"],
    [{ type: "cancelled" } as const, "Review cancelled", "completion-cancelled"],
  ])("uses a distinct completion state for %s", (completion, title, className) => {
    const { container } = render(createElement(CompletionScreen, { completion }));
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
    expect(container.querySelector(".completion-icon")).toHaveClass(className);
  });

  it("automatically closes the tab after 60 seconds", () => {
    vi.useFakeTimers();
    const onAutoClose = vi.fn();
    render(createElement(CompletionScreen, {
      completion: { type: "revision" },
      onAutoClose,
    }));

    expect(screen.getByText("This tab will close automatically in 60 seconds.")).toBeVisible();
    act(() => vi.advanceTimersByTime(59_000));
    expect(onAutoClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1_000));
    expect(onAutoClose).toHaveBeenCalledOnce();
  });

  it("keeps the tab open when automatic closing is cancelled", () => {
    vi.useFakeTimers();
    const onAutoClose = vi.fn();
    render(createElement(CompletionScreen, {
      completion: { type: "cancelled" },
      onAutoClose,
    }));

    fireEvent.click(screen.getByRole("button", { name: "Keep tab open" }));
    expect(screen.getByText("Automatic closing cancelled.")).toBeVisible();
    act(() => vi.advanceTimersByTime(60_000));
    expect(onAutoClose).not.toHaveBeenCalled();
  });
});

describe("saved view preferences", () => {
  it("opens in the file view and diff layout saved by an earlier run and saves a change for the next run", async () => {
    const preferences = new FilePreferenceStore({
      REVIEWONATOR_STATE_DIR: await mkdtemp(join(tmpdir(), "reviewonator-view-preferences-")),
    });
    await preferences.update({ viewMode: "all", diffStyle: "split" });
    await openPage(serveSession(new ReviewSession(pullRequest, patch, review, new AppGateway(), discussion), preferences));

    render(createElement(App));

    expect(await screen.findByRole("button", { name: "All files" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Split" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Single file" }));
    fireEvent.click(screen.getByRole("button", { name: "Unified" }));

    expect(screen.getByRole("button", { name: "Single file" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(async () => expect(await preferences.read()).toEqual({
      theme: "system",
      palette: "copper",
      viewMode: "single",
      diffStyle: "unified",
      collapsedBriefings: [],
    }));
  });
});

describe("an early review", () => {
  const starting = { ...review, summary: "", recommendation: "COMMENT" as const, comments: [], userThreads: [] };

  async function earlyApp() {
    let emitSessionUpdate: (() => void) | undefined;
    vi.stubGlobal("EventSource", class {
      onerror: (() => void) | null = null;
      addEventListener(type: string, listener: EventListener) {
        if (type === "session") emitSessionUpdate = () => listener(new Event("session"));
      }
      close() {}
    });
    const session = new ReviewSession(pullRequest, patch, starting, new AppGateway(), discussion, true, [], { early: true });
    serveSession(session);
    render(createElement(App));
    await screen.findByText("AI reviewing");
    return { session, update: () => act(() => emitSessionUpdate?.()) };
  }

  async function openLineDraft(line: number) {
    const target = [...document.querySelector("diffs-container")!.shadowRoot!.querySelectorAll(`[data-line='${line}']`)][0];
    target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, pointerType: "mouse" }));
    fireEvent.click(screen.getByRole("button", { name: "Add a comment to this line" }));
    return screen.findByRole("region", { name: `Your comment for src/example.ts line ${line}` });
  }

  it("shows that the AI is still reading and reviewing, with the time since it started", async () => {
    // Only Date is fake: the clock stands still unless the test moves it, and the panel's real
    // one-second interval shows each new time. Faking timers too would stall the page load.
    vi.useFakeTimers({ toFake: ["Date"] });
    const started = new Date("2026-11-06T10:00:00Z").getTime();
    vi.setSystemTime(started);
    vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
    const session = new ReviewSession(pullRequest, patch, starting, new AppGateway(), discussion, true, [], { early: true });
    serveSession(session);
    vi.setSystemTime(started + (4 * 60 + 12) * 1_000);
    render(createElement(App));

    expect(await screen.findByText("AI reviewing")).toBeVisible();
    expect(screen.getByRole("region", { name: "About this PR" })).toHaveTextContent("The AI is reading the pull request");
    expect(screen.getByText("The AI is reviewing this pull request")).toBeVisible();
    expect(screen.getByText("4:12")).toBeVisible();
    expect(screen.queryByText("Recommended decision")).toBeNull();
    expect(screen.queryByText(/If the agent has stopped/)).toBeNull();

    vi.setSystemTime(started + (4 * 60 + 13) * 1_000);
    expect(await screen.findByText("4:13", undefined, { timeout: 2_000 })).toBeVisible();
    vi.setSystemTime(started + 15 * 60 * 1_000);
    expect(await screen.findByText("15:00", undefined, { timeout: 2_000 })).toBeVisible();
    expect(screen.getByText("If the agent has stopped, cancel this review and run the skill again.")).toBeVisible();
    session.cancel();
  });

  it("leaves the reviewer on the files when the findings arrive, and counts them on the other tab", async () => {
    const { session, update } = await earlyApp();
    expect(screen.getByRole("tab", { name: "Files 1" })).toHaveAttribute("aria-selected", "true");

    session.deliver({ ...starting, summary: "The change looks safe.", comments: review.comments }, true);
    update();

    expect(await screen.findByRole("tab", { name: "Comments 2" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Files 1" })).toHaveAttribute("aria-selected", "true");
    session.cancel();
  });

  it("counts a comment the reviewer is still writing on the tab of the comments", async () => {
    const { session } = await earlyApp();
    expect(screen.getByRole("tab", { name: "Comments" })).toBeVisible();

    await openLineDraft(3);

    fireEvent.click(screen.getByRole("tab", { name: "Comments 1" }));
    expect(screen.getByText("My comments").closest(".panel-section-heading")?.querySelector("strong")).toHaveTextContent(/^1$/);
    session.cancel();
  });

  it("keeps publishing closed until the AI finishes its review", async () => {
    const { session } = await earlyApp();

    expect(screen.getByRole("button", { name: /Review and publish/ })).toBeDisabled();
    expect(screen.getByText("Available when the AI finishes its review")).toBeVisible();
    expect(screen.queryByText("No actionable findings.")).toBeNull();
    // With nothing to read on the comments tab yet, the panel opens on the files, and the tab counts nothing.
    expect(screen.getByRole("tab", { name: "Files 1" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Comments" }));
    expect(screen.getByRole("navigation", { name: "Review findings" }))
      .toHaveTextContent("Findings arrive when the AI finishes its review");
    expect(document.querySelector(".selection-summary")).toBeNull();
    expect(screen.getByRole("tab", { name: "Proposed review" })).toHaveTextContent(/^Proposed review$/);
    expect(document.querySelector(".findings-heading strong")).toBeNull();
    expect(document.querySelector(".findings-heading")).toHaveTextContent(/^Review findings$/);
    session.cancel();
  });

  it("shows About this PR as soon as the AI delivers it", async () => {
    const { session, update } = await earlyApp();

    session.deliver({ ...starting, briefing: { text: "PR przenosi odpowiedź do stałej." } }, false);
    update();

    const briefing = await screen.findByText("PR przenosi odpowiedź do stałej.");
    expect(briefing.closest("section")).toHaveTextContent("PR by octocat");
    expect(screen.queryByText("The AI is reading the pull request")).toBeNull();
    expect(screen.getByText("The AI is reviewing this pull request")).toBeVisible();
    session.cancel();
  });

  it("queues messages for the AI while it reviews and sends them when the review arrives", async () => {
    const { session, update } = await earlyApp();

    const first = await openLineDraft(3);
    fireEvent.change(within(first).getByRole("textbox"), { target: { value: "This branch skips validation." } });
    expect(screen.getByRole("button", { name: "Queue 1 request for AI" })).toBeEnabled();
    fireEvent.click(within(first).getByRole("button", { name: "Queue for AI" }));

    const thread = await waitFor(() => {
      const article = screen.getAllByText("This branch skips validation.")
        .map((element) => element.closest("article")).find(Boolean);
      if (!article) throw new Error("The queued line comment has no discussion card yet.");
      return article;
    });
    expect(thread).toHaveTextContent("Queued, sent when the AI finishes its review");
    expect(within(thread).queryByRole("textbox")).toBeNull();
    expect(within(thread).queryByRole("button", { name: "Dismiss discussion" })).toBeNull();
    expect(screen.getByText("AI reviewing")).toBeVisible();

    const second = await openLineDraft(2);
    fireEvent.change(within(second).getByRole("textbox"), { target: { value: "Why is this a constant?" } });
    fireEvent.click(within(second).getByRole("button", { name: "Queue for AI" }));
    await screen.findAllByText("Why is this a constant?");
    await waitFor(() => expect(session.review.userThreads).toHaveLength(2));
    expect(screen.queryByRole("alert")).toBeNull();
    // The tab of the comments counts the reviewer's own two, although no finding has arrived yet.
    fireEvent.click(screen.getByRole("tab", { name: "Comments 2" }));
    expect(screen.getByRole("button", { name: /Queued.*src\/example\.ts:3/ })).toBeVisible();
    expect(screen.queryByText("Waiting for agent")).toBeNull();

    session.deliver({ ...starting, summary: "The change looks safe.", comments: review.comments }, true);
    update();

    expect(await screen.findByText(review.comments[0].body)).toBeVisible();
    expect(screen.getByText("AI working")).toBeVisible();
    expect(screen.queryByText("Queued, sent when the AI finishes its review")).toBeNull();
    expect(screen.getAllByText("Waiting for the AI agent to respond.")).toHaveLength(2);
    expect(screen.queryByText("The AI is reviewing this pull request")).toBeNull();
    expect(screen.queryByText("Findings arrive when the AI finishes its review")).toBeNull();
    expect(screen.queryByText("Available when the AI finishes its review")).toBeNull();
    expect(screen.getByRole("button", { name: /Review and publish/ })).toBeEnabled();
    await expect(session.waitForAgentRequest()).resolves.toMatchObject({
      newThreads: [{ line: 3, message: "This branch skips validation." }, { line: 2, message: "Why is this a constant?" }],
    });
    session.cancel();
  });

  it("queues a discussion about the user's own comment from its card", async () => {
    const { session } = await earlyApp();
    const draft = await openLineDraft(3);
    fireEvent.change(within(draft).getByRole("textbox"), { target: { value: "Rename this before release." } });
    fireEvent.click(within(draft).getByRole("button", { name: "Add comment" }));
    const card = (await screen.findByText("Rename this before release.")).closest("article")!;

    fireEvent.click(within(card).getByRole("button", { name: "Discuss with AI" }));
    fireEvent.change(within(card).getByLabelText("What do you want to discuss with the AI agent?"), {
      target: { value: "Is this name really wrong?" },
    });
    fireEvent.click(within(card).getByRole("button", { name: "Queue for AI" }));

    await waitFor(() => expect(card).toHaveTextContent("Queued, sent when the AI finishes its review"));
    expect(card).toHaveTextContent("Is this name really wrong?");
    expect(within(card).queryByRole("textbox")).toBeNull();
    expect(within(card).getByRole("button", { name: "Queued for AI" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "Proposed review 1" })).toBeVisible();
    expect(document.querySelector(".findings-heading strong")).toHaveTextContent("1");
    fireEvent.click(screen.getByRole("tab", { name: "Comments 1" }));
    expect(screen.getByRole("button", { name: /You Queued 1 discussion messages H1/ })).toBeVisible();
    expect(screen.getByText((_content, element) => Boolean(
      element?.classList.contains("selection-summary")
      && element.textContent?.replace(/\s+/g, " ").includes("0 of 1 comments selected") === true
    ))).toBeVisible();
    session.cancel();
  });
});
