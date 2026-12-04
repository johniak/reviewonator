import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reviewDocumentSchema, validateReviewLocations } from "../../src/domain/review";
import { GitLabClient } from "../../src/gitlab/client";
import { createApp } from "../../src/server/app";
import { ReviewSession } from "../../src/server/session";
import { App } from "../../web/App";
import { FakeGitLab, mrUrl } from "../gitlab/fake-gitlab";

const review = reviewDocumentSchema.parse({
  version: 2,
  prUrl: mrUrl,
  languages: { comments: "English", reviewerNotes: "Polish" },
  summary: "The change needs one correction before it is safe to merge.",
  recommendation: "REQUEST_CHANGES",
  briefing: { text: "This change makes the answer reusable." },
  userThreads: [],
  comments: [{
    id: "S1",
    type: "line",
    severity: "bug",
    path: "src/example.ts",
    line: 2,
    side: "RIGHT",
    body: "This value should come from the caller.",
    reviewerExplanation: "Co: Wartość powinna pochodzić od wywołującego. Dlaczego: Obecna implementacja zwraca zawsze to samo.",
  }],
});

/** The whole page a person on GitLab reads and hears: its text and its accessible labels. */
function pageWording(): string {
  const labels = [...document.body.querySelectorAll("[aria-label], [title]")]
    .map((element) => `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`);
  return `${document.body.textContent} ${labels.join(" ")}`;
}

const otherHostWording = /GitHub|pull request|\bPRs?\b/i;

/** The page's event stream, read from the server the way a browser reads it. */
function eventSourceOf(server: ReturnType<typeof createApp>) {
  return class {
    onerror: (() => void) | null = null;
    private readonly listeners = new Map<string, Array<(event: Event) => void>>();
    private reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    private closed = false;

    constructor(url: string) {
      void this.read(url);
    }

    addEventListener(type: string, listener: (event: Event) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }

    close() {
      this.closed = true;
      void this.reader?.cancel();
    }

    private async read(url: string) {
      const response = await server.request(url);
      this.reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await this.reader.read();
        if (done || this.closed) break;
        text += decoder.decode(value, { stream: true });
        for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
          const type = /^event: (.+)$/m.exec(text.slice(0, end))?.[1];
          text = text.slice(end + 2);
          if (type) for (const listener of this.listeners.get(type) ?? []) listener(new Event(type));
        }
      }
      // A browser reports a stream that ended and connects again.
      if (!this.closed) this.onerror?.();
    }
  };
}

/** Opens the page on a real session that talks to the GitLab client, with a GitLab behind `glab` that keeps state. */
async function openMergeRequest(
  gitlab: FakeGitLab,
  { live = false, pause }: { live?: boolean; pause?: (milliseconds: number) => Promise<void> } = {},
) {
  gitlab.discussions = [
    { notes: [{ id: 10, type: null, body: "Why now?", author: { username: "maintainer" }, created_at: "2026-07-14T12:00:00Z", system: false }] },
    { notes: [{ id: 11, type: null, body: "approved this merge request", author: { username: "maintainer" }, created_at: "2026-07-14T13:00:00Z", system: true }] },
  ];
  const host = new GitLabClient(gitlab, "gitlab.com", process.env, pause);
  const loaded = await host.loadPullRequest(mrUrl);
  validateReviewLocations(review, loaded.patch);
  const session = new ReviewSession(loaded.pullRequest, loaded.patch, review, host, loaded.discussion, live, loaded.viewedFiles);
  const serverApp = createApp({ html: "<html></html>", favicon: "<svg></svg>", token: "secret", session });
  vi.stubGlobal("EventSource", eventSourceOf(serverApp));
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const value = input instanceof Request ? input.url : input.toString();
    const url = new URL(value, "http://reviewonator.local");
    return serverApp.request(`${url.pathname}${url.search}`, init);
  });
  window.location.hash = "secret";
  render(<App />);
  await screen.findByRole("link", { name: "View merge request on GitLab" });
  return session;
}

async function publish(decision: RegExp) {
  fireEvent.click((await screen.findAllByRole("button", { name: "Include" }))[0]);
  await waitFor(() => expect(screen.getByRole("button", { name: /Review and publish/ })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: /Review and publish/ }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("radio", { name: decision }));
  return dialog;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("a review session of a GitLab merge request", () => {
  it("speaks of a merge request on GitLab everywhere, links to GitLab, and offers no Viewed controls", async () => {
    await openMergeRequest(new FakeGitLab());

    expect(screen.getByRole("link", { name: "View merge request on GitLab" })).toHaveAttribute("href", mrUrl);
    expect(screen.getByRole("link", { name: "View merge request on GitLab" })).toHaveTextContent("View MR on GitLab");
    expect(screen.getByRole("region", { name: "About this MR" })).toHaveTextContent("MR by octocat · Commits also by Someone Else");
    fireEvent.click(screen.getByRole("tab", { name: /^Files/ }));
    fireEvent.click(screen.getByRole("button", { name: "Commits" }));
    expect(screen.getByRole("link", { name: /Explain the answer/ }))
      .toHaveAttribute("href", "https://gitlab.com/acme/platform/widgets/-/commit/head-sha");
    expect(screen.queryByRole("checkbox", { name: /Viewed/ })).toBeNull();
    expect(pageWording()).not.toMatch(otherHostWording);

    fireEvent.click(screen.getByRole("tab", { name: "MR discussion 2" }));

    expect(await screen.findByRole("region", { name: "Existing merge request discussion" })).toHaveTextContent("Merge request review");
    expect(screen.getAllByRole("link", { name: "Open maintainer's comment on GitLab" })[0])
      .toHaveAttribute("href", `${mrUrl}#note_10`);
    expect(pageWording()).not.toMatch(otherHostWording);
  });

  it("publishes to GitLab and shows what GitLab recorded", async () => {
    const gitlab = new FakeGitLab();
    await openMergeRequest(gitlab);

    const dialog = await publish(/Request changes/);

    expect(within(dialog).getByRole("heading", { name: "Publish this review to GitLab?" })).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: /Approve/ })).toHaveAccessibleName(/Approve these merge request changes\./);
    // GitLab keeps one decision per reviewer, so the person publishing has to know what a plain review replaces.
    expect(within(dialog).getByRole("radio", { name: /^Comment/ })).toHaveAccessibleName(
      "Comment Submit feedback without a formal decision. GitLab withdraws a change request you made earlier.",
    );
    expect(within(dialog).getByRole("link", { name: /About GitLab reviews/ }))
      .toHaveAttribute("href", "https://docs.gitlab.com/user/project/merge_requests/reviews/");
    expect(pageWording()).not.toMatch(otherHostWording);

    fireEvent.click(within(dialog).getByRole("checkbox", { name: "I confirm that Reviewonator may publish this review to GitLab." }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish review" }));

    expect(await screen.findByRole("heading", { name: "Changes requested" })).toBeVisible();
    expect(screen.getByText("Your change request is now on GitLab.")).toBeVisible();
    expect(screen.getByRole("link", { name: /View review on GitLab/ })).toHaveAttribute("href", mrUrl);
    expect(screen.getByText(/This tab will close automatically/)).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(pageWording()).not.toMatch(otherHostWording);
    expect(gitlab.published.map((draft) => draft.note)).toEqual(["This value should come from the caller."]);
    expect(gitlab.summaries).toEqual(["The change needs one correction before it is safe to merge."]);
    expect(gitlab.reviewerState).toBe("requested_changes");
  });

  describe("when GitLab's limit of requests is reached while a review is being published", () => {
    const waits = "GitLab's limit of requests is reached. Reviewonator waits a minute and then goes on by itself.";

    /** Opens the page on a GitLab whose minute of waiting lasts until the test lets it pass. */
    async function openWithLimit(live: boolean) {
      const gitlab = new FakeGitLab();
      let pass!: () => void;
      const minute = new Promise<void>((resolve) => { pass = resolve; });
      await openMergeRequest(gitlab, {
        live,
        pause: () => minute.then(() => { gitlab.requestsLeft = Number.POSITIVE_INFINITY; }),
      });
      const dialog = await publish(/^Comment/);
      gitlab.requestsLeft = 0;
      fireEvent.click(within(dialog).getByRole("checkbox", { name: /I confirm/ }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Publish review" }));
      return { gitlab, dialog, pass };
    }

    it.each([
      ["a page that is not live", false],
      ["a live page", true],
    ])("says on %s that GitLab makes it wait a minute, and publishes when the minute has passed", async (_page, live) => {
      const { gitlab, dialog, pass } = await openWithLimit(live);

      expect(await within(dialog).findByRole("status")).toHaveTextContent(waits);
      expect(within(dialog).getByRole("button", { name: "Publishing…" })).toBeDisabled();
      // The wait is not an error, and the stream of a live page stays connected through it.
      expect(screen.queryByRole("alert")).toBeNull();
      expect(gitlab.published).toEqual([]);

      pass();

      expect(await screen.findByRole("heading", { name: "Review comment published" })).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(gitlab.published.map((draft) => draft.note)).toEqual(["This value should come from the caller."]);
    });
  });

  it("says so when GitLab recorded less than was asked for, and keeps the tab open for the warning", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const gitlab = new FakeGitLab();
    gitlab.mayRequestChanges = false;
    await openMergeRequest(gitlab);

    const dialog = await publish(/Request changes/);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /I confirm/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish review" }));

    // The review went out as a plain comment, so the page must not claim a change request.
    expect(await screen.findByRole("heading", { name: "Review comment published" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Changes requested" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The review is published, but GitLab did not record a change request. Only someone who may approve this merge request can request changes.",
    );
    expect(screen.queryByText(/This tab will close automatically/)).toBeNull();
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    act(() => vi.advanceTimersByTime(120_000));
    expect(close).not.toHaveBeenCalled();
    expect(gitlab.published).toHaveLength(1);
  });

  it("approves the merge request", async () => {
    const gitlab = new FakeGitLab();
    await openMergeRequest(gitlab);

    const dialog = await publish(/Approve/);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /I confirm/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish review" }));

    expect(await screen.findByRole("heading", { name: "Merge request approved" })).toBeVisible();
    expect(screen.getByText("Your approval is now on GitLab.")).toBeVisible();
    expect(gitlab.approvedWith).toEqual([{ sha: "head-sha" }]);
  });

  it("shows GitLab's refusal in the dialog and publishes nothing when the user may not approve", async () => {
    const gitlab = new FakeGitLab();
    gitlab.approvals = { user_can_approve: false, user_has_approved: false };
    await openMergeRequest(gitlab);

    const dialog = await publish(/Approve/);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /I confirm/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish review" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "GitLab does not let you approve this merge request. Publish the review as a comment instead.",
    );
    expect(gitlab.writes).toEqual([]);
  });
});
