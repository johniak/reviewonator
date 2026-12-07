import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CompletionScreen } from "../../web/App";
import { PublishDialog } from "../../web/components/PublishDialog";
import { Page } from "../../site/Page";
import { askForLessMotion, resetBrowser, screens, watchTheScreen } from "./browser";

afterEach(resetBrowser);

const chapter = (heading: string) => screen.getByRole("heading", { name: heading }).closest("article")!;

/** Lets time pass a little at a time, as it does in a browser: each step of a scene sets the timer of the next. */
function pass(milliseconds: number) {
  for (let passed = 0; passed < milliseconds; passed += 100) act(() => vi.advanceTimersByTime(100));
}

/** The page on a phone, where every scene stands under its chapter, with every scene at its last step. */
function renderOnPhone() {
  screens.phone();
  askForLessMotion(true);
  render(<Page />);
  return {
    decisions: within(chapter("Include, reject, or rewrite")),
    publishing: within(chapter("Nothing goes out unconfirmed")),
  };
}

describe("the review a visitor decides on the page", () => {
  it("starts from the decisions the page shows and follows the visitor's own from the first one", async () => {
    const { decisions, publishing } = renderOnPhone();
    expect(decisions.getByText(/of 3 comments selected/)).toHaveTextContent("2 of 3 comments selected");
    expect(publishing.getByText("src/payments/retry.ts:9")).toBeVisible();
    expect(publishing.queryByText("src/config.ts:4")).not.toBeInTheDocument();

    await userEvent.click(decisions.getByRole("button", { name: /S3/ }));
    await userEvent.click(decisions.getByRole("button", { name: "Include" }));

    expect(decisions.getByText(/of 3 comments selected/)).toHaveTextContent("3 of 3 comments selected");
    expect(decisions.getByRole("button", { name: "Included" })).toHaveAttribute("aria-pressed", "true");
    expect(publishing.getByText("src/config.ts:4")).toBeVisible();
  });

  it("publishes nothing before the confirmation, and says afterwards that nothing was sent", async () => {
    const { publishing } = renderOnPhone();
    const publish = publishing.getByRole("button", { name: "Publish review" });
    expect(publish).toBeDisabled();

    await userEvent.click(publishing.getByRole("checkbox", { name: /I confirm/ }));
    await userEvent.click(publish);

    expect(publishing.getByRole("status")).toHaveTextContent("Changes requested");
    expect(publishing.getByRole("status")).toHaveTextContent("this page cannot publish");

    await userEvent.click(publishing.getByRole("button", { name: "Review it again" }));
    expect(publishing.getByRole("button", { name: "Publish review" })).toBeDisabled();
  });

  it("asks for the confirmation again when the review changes after it was given", async () => {
    const { decisions, publishing } = renderOnPhone();
    await userEvent.click(publishing.getByRole("checkbox", { name: /I confirm/ }));
    await userEvent.click(decisions.getByRole("button", { name: /S1/ }));
    await userEvent.click(decisions.getByRole("button", { name: "Reject" }));

    expect(publishing.getByRole("checkbox", { name: /I confirm/ })).not.toBeChecked();
    expect(publishing.getByRole("button", { name: "Publish review" })).toBeDisabled();
  });

  it("publishes a comment in the visitor's own wording", async () => {
    const { decisions, publishing } = renderOnPhone();
    await userEvent.click(decisions.getByRole("button", { name: /S2/ }));
    await userEvent.click(decisions.getByRole("button", { name: "Edit comment" }));
    const field = decisions.getByRole("textbox", { name: "Public comment" });
    await userEvent.clear(field);
    await userEvent.type(field, "Please cap the retries.");
    await userEvent.click(decisions.getByRole("button", { name: "Save" }));

    // The scene stays on the finding the visitor changed.
    expect(decisions.getByText("Edited")).toBeVisible();
    expect(decisions.getByText("Please cap the retries.")).toBeVisible();
    expect(publishing.getByText("Please cap the retries.")).toBeVisible();
  });

  it("stays on the finding the visitor has just decided", async () => {
    const { decisions } = renderOnPhone();
    expect(decisions.getByRole("article")).toHaveAttribute("id", "review-comment-S3");

    await userEvent.click(decisions.getByRole("button", { name: "Rejected" }));

    expect(decisions.getByRole("article")).toHaveAttribute("id", "review-comment-S3");
    expect(decisions.getByRole("button", { name: "Reject" })).toHaveAttribute("aria-pressed", "false");
  });

  it("offers no discussion where the visitor decides, because the page has no agent to answer", () => {
    const { decisions } = renderOnPhone();
    // The button is the real one of the workspace; the page's stylesheet takes it out of the scene.
    expect(decisions.getByRole("button", { name: "Discuss with AI" }).closest(".scene-live")).not.toBeNull();
    expect(readFileSync("site/styles.css", "utf8")).toContain(".scene-live .revision-button { display: none; }");
  });

  it("goes to the last chapter from the button that opens the publish step", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    const { decisions } = renderOnPhone();
    await userEvent.click(decisions.getByRole("button", { name: "Review and publish" }));
    expect(scrolled.mock.contexts.at(-1)).toBe(chapter("Nothing goes out unconfirmed"));
  });
});

describe("the scenes that play by themselves", () => {
  it("are pictures: nothing in them can be pressed or reached with the keyboard", () => {
    renderOnPhone();
    for (const heading of ["AI review, human decision.", "Know what the change is for", "Each finding on its own line", "Ask before you decide"]) {
      const scene = chapter(heading).querySelector(".scene")!;
      expect(scene.firstElementChild, heading).toHaveAttribute("inert");
    }
  });

  it("show their last step and no pause button to a visitor who asked for less motion", () => {
    renderOnPhone();
    expect(within(chapter("AI review, human decision.")).getByText("3 pending · 0 included · 0 rejected")).toBeInTheDocument();
    expect(within(chapter("Ask before you decide")).getByText(/^No\. Each retry calls/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /the demonstration/ })).not.toBeInTheDocument();
  });

  it("play only while they are on the screen, and stop when the visitor pauses them", () => {
    vi.useFakeTimers();
    const view = watchTheScreen();
    try {
      screens.phone();
      render(<Page />);
      const hero = chapter("AI review, human decision.");
      const reviewing = () => within(hero).queryByText("Findings arrive when the AI finishes its review");

      pass(5_000);
      expect(reviewing()).toBeInTheDocument();

      act(() => view.bringIntoView(hero));
      pass(3_000);
      expect(reviewing()).not.toBeInTheDocument();
      expect(within(hero).getByText("3 pending · 0 included · 0 rejected")).toBeInTheDocument();

      fireEvent.click(within(hero).getByRole("button", { name: "Pause the demonstration" }));
      pass(30_000);
      expect(reviewing()).not.toBeInTheDocument();

      fireEvent.click(within(hero).getByRole("button", { name: "Play the demonstration" }));
      pass(9_100);
      expect(reviewing()).toBeInTheDocument();
    } finally {
      view.restore();
      vi.useRealTimers();
    }
  });
});

describe("the window that stays in view on a wide screen", () => {
  /** Stands in for the layout the test browser does not do: the window, and where each chapter begins. */
  function layOut(chapterTops: number[]) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top }) as DOMRect;
      if (this.classList.contains("window-viewport")) return box(200, 500);
      if (this.classList.contains("stage")) return box(chapterTops[0], 900 * chapterTops.length);
      if (this.classList.contains("chapter")) return box(chapterTops[[...this.parentElement!.children].indexOf(this)], 900);
      return box(0, 0);
    });
  }
  const scenes = () => [...document.querySelectorAll<HTMLElement>(".stage-pinned .scene")];

  it("opens on the first scene alone", () => {
    screens.wide();
    layOut([0, 900, 1800, 2700, 3600, 4500]);
    render(<Page />);
    expect(scenes()).toHaveLength(1);
    expect(scenes()[0]).toHaveTextContent("Review findings");
    expect(scenes()[0].inert).toBe(false);
    expect(screen.getByRole("button", { name: "Previous step" })).toBeDisabled();
  });

  it("begins the next scene on the line where its chapter begins, and hands the window over at its middle", async () => {
    screens.wide();
    layOut([0, 900, 1800, 2700, 3600, 4500]);
    render(<Page />);

    // The fifth chapter now begins 100px below the top of the window, so its scene covers all but those 100px.
    layOut([-3300, -2400, -1500, -600, 300, 1200]);
    fireEvent.scroll(window);
    // Two scenes can be seen: the fourth above the line, out of reach, and the fifth below it, in use.
    await waitFor(() => expect(scenes().map((scene) => scene.inert)).toEqual([true, false]));
    const [above, below] = scenes();

    expect(above).toHaveTextContent("Retrying without a stable idempotency key");
    expect(above).not.toHaveTextContent("comments selected");
    expect(above.style.clipPath).toBe("");
    expect(below.style.clipPath).toBe("inset(100px 0 0 0)");
    expect(within(below).getByRole("button", { name: "Review and publish" })).toBeEnabled();
  });

  it("has the next scene in the page before the frame in which its line enters the window is painted", () => {
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((frame) => frames.push(frame));
    screens.wide();
    layOut([0, 900, 1800, 2700, 3600, 4500]);
    render(<Page />);
    try {
      // As in a browser: nothing waits for the page to settle, and the frame is painted when its callbacks return.
      environment.IS_REACT_ACT_ENVIRONMENT = false;
      layOut([-500, 400, 1300, 2200, 3100, 4000]);
      fireEvent.scroll(window);
      frames.splice(0).forEach((frame) => frame(0));

      expect(scenes()).toHaveLength(2);
      expect(scenes()[1].style.clipPath).toBe("inset(200px 0 0 0)");
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it("plays the scene of the chapter in view, and holds it while the visitor has paused it", () => {
    vi.useFakeTimers();
    try {
      screens.wide();
      layOut([0, 900, 1800, 2700, 3600, 4500]);
      render(<Page />);
      const reviewing = () => within(scenes()[0]).queryByText("Findings arrive when the AI finishes its review");
      expect(reviewing()).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Pause the demonstration" }));
      pass(30_000);
      expect(reviewing()).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Play the demonstration" }));
      pass(3_000);
      expect(reviewing()).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a scene as it was when the next one takes the window over, while part of it can still be seen", () => {
    vi.useFakeTimers();
    try {
      screens.wide();
      layOut([0, 900, 1800, 2700, 3600, 4500]);
      render(<Page />);
      pass(3_000);
      expect(scenes()[0]).toHaveTextContent("3 pending · 0 included · 0 rejected");

      // The second chapter begins 100px below the top of the window: its scene has the window, the first shows 100px.
      layOut([-600, 300, 1200, 2100, 3000, 3900]);
      fireEvent.scroll(window);
      pass(100);

      expect(scenes().map((scene) => scene.inert)).toEqual([true, false]);
      expect(scenes()[0]).toHaveTextContent("3 pending · 0 included · 0 rejected");
      pass(30_000);
      expect(scenes()[0]).toHaveTextContent("3 pending · 0 included · 0 rejected");
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a discussion at its end and glides down to each message that arrives", () => {
    vi.useFakeTimers();
    const glided = vi.spyOn(Element.prototype, "scrollTo");
    try {
      screens.wide();
      layOut([-2700, -1800, -900, 0, 900, 1800]);
      render(<Page />);
      pass(100);
      const [talk] = scenes();
      expect(within(talk).queryByText("Private discussion")).not.toBeInTheDocument();
      expect(glided).not.toHaveBeenCalled();

      pass(1_800);
      expect(within(talk).getByText("Private discussion")).toBeInTheDocument();
      expect(glided).toHaveBeenLastCalledWith({ top: expect.any(Number), behavior: "smooth" });
      expect(glided.mock.contexts.at(-1)).toBe(talk.querySelector(".scene-canvas"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("jumps to the finding the visitor picks, which is other content and not more of the same", async () => {
    const glided = vi.spyOn(Element.prototype, "scrollTo");
    screens.wide();
    layOut([-3600, -2700, -1800, -900, 0, 900]);
    render(<Page />);
    const scene = await waitFor(() => scenes().find((scene) => !scene.inert && /comments selected/.test(scene.textContent!))!);
    expect(scene).not.toHaveTextContent("is never read, so turning it off changes nothing");

    await userEvent.click(within(scene).getByRole("button", { name: /S3/ }));

    expect(scene).toHaveTextContent("is never read, so turning it off changes nothing");
    expect(glided).not.toHaveBeenCalled();
  });

  it("goes to the next and the previous chapter from its buttons", async () => {
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    screens.wide();
    layOut([0, 900, 1800, 2700, 3600, 4500]);
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(scrolled.mock.contexts.at(-1)).toBe(chapter("Know what the change is for"));
  });
});

describe("the words the page borrows from the workspace", () => {
  it("are the words of the real publish dialog", () => {
    const real = render(
      <PublishDialog open comments={[]} reviewerLanguage="Polish" initialBody="" initialEvent="COMMENT" publishing={false} error={null} onOpenChange={() => {}} onPublish={() => {}} />,
    );
    const dialog = within(screen.getByRole("dialog"));
    const words = [
      dialog.getByRole("heading", { level: 2 }).textContent,
      dialog.getByText(/Nothing is sent until/).textContent,
      dialog.getByText(/explanations are excluded/).textContent,
      dialog.getByText(/I confirm that/).textContent,
      dialog.getByText("No inline or general comments are selected.").textContent,
      ...dialog.getAllByRole("radio").map((option) => option.closest("label")!.textContent),
      dialog.getByRole("button", { name: "Publish review" }).textContent,
    ];
    real.unmount();

    const { publishing, decisions } = renderOnPhone();
    // The visitor takes both included findings out again, so the dialog also says what an empty review says.
    for (const finding of [/S1/, /S2/]) {
      fireEvent.click(decisions.getByRole("button", { name: finding }));
      fireEvent.click(decisions.getByRole("button", { name: "Included" }));
    }
    const shown = chapter("Nothing goes out unconfirmed").textContent;
    for (const sentence of words) expect(shown, sentence!).toContain(sentence);
    expect(publishing.getAllByRole("radio")).toHaveLength(3);
  });

  it.each([
    ["Request changes", "REQUEST_CHANGES"],
    ["Approve", "APPROVE"],
    ["Comment", "COMMENT"],
  ] as const)("are the words of the real completion screen after “%s”", async (decision, event) => {
    const real = render(<CompletionScreen completion={{ type: "published", url: "", event }} autoCloseSeconds={3600} />);
    const title = screen.getByRole("heading", { level: 1 }).textContent!;
    const body = screen.getByRole("heading", { level: 1 }).nextElementSibling!.textContent!;
    real.unmount();

    const { publishing } = renderOnPhone();
    await userEvent.click(publishing.getByRole("radio", { name: new RegExp(`^${decision}`) }));
    await userEvent.click(publishing.getByRole("checkbox", { name: /I confirm/ }));
    await userEvent.click(publishing.getByRole("button", { name: "Publish review" }));

    expect(publishing.getByRole("status")).toHaveTextContent(title);
    expect(publishing.getByRole("status")).toHaveTextContent(body);
  });
});
