import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Page } from "../../site/Page";
import { cameraTransform, frameSize, heroPose } from "../../site/stage/frame";
import { sceneNames } from "../../site/workspace/scenes";
import { askForLessMotion, loadEmptyFrames, openFrame, provideStorage, resetBrowser, screens, watchTheScreen } from "./browser";

let takeFramesAway: () => void;
let takeStorageAway: () => void;

beforeEach(() => {
  takeFramesAway = loadEmptyFrames();
  takeStorageAway = provideStorage();
});

afterEach(() => {
  takeFramesAway();
  takeStorageAway();
  resetBrowser();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.palette;
});

const chapter = (heading: string) => screen.getByRole("heading", { name: heading }).closest("article")!;
/** What lies over the scenes of a window: the last thing in it. */
const paneOf = (around: Element) => around.querySelector<HTMLElement>(".window-scenes > .window-pane:last-child")!;
const headings = [
  "AI review, human decision.",
  "It starts in your terminal",
  "Know what the change is for",
  "Ask before you decide",
  "Add what the AI missed",
  "Include, reject, or rewrite",
  "Nothing goes out unconfirmed",
];
/** The last thing the page told a workspace about `subject`. */
const last = (told: Array<Record<string, unknown>>, subject: string) => told.filter((message) => subject in message).at(-1)?.[subject];

describe("the chapters of the page", () => {
  it("have a scene of the workspace each, in the order of a review", () => {
    screens.wide();
    render(<Page />);
    expect(screen.getAllByRole("article").slice(0, headings.length).map((article) => within(article).getAllByRole("heading")[0].textContent)).toEqual(headings);
    expect(sceneNames).toHaveLength(headings.length);
  });
});

describe("the window that stays in view on a wide screen", () => {
  /** The window of the page: 800 pixels wide at the right of a screen 1440 wide, 500 high, 200 from the top. */
  const windowBox = { left: 580, top: 200, width: 800, height: 500 };
  /** Where the first words of the page end, and how far the visitor has scrolled. */
  let scrolled = 0;

  /** Stands in for the layout the test browser does not do: the window, and where each chapter begins. */
  function layOut(chapterTops: number[]) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = (top: number, height: number, left = 0, width = 0) => ({ top, height, bottom: top + height, left, right: left + width, width, x: left, y: top }) as DOMRect;
      if (this.classList.contains("window-viewport")) return box(windowBox.top, windowBox.height, windowBox.left, windowBox.width);
      if (this.classList.contains("stage")) return box(chapterTops[0], 900 * (chapterTops.length + 1));
      if (this.classList.contains("chapter")) return box(chapterTops[[...this.parentElement!.children].indexOf(this)], 900);
      // The further words of the first chapter begin a screen under its top.
      if (this.classList.contains("chapter-more")) return box(chapterTops[0] + 900, 900);
      if (this.classList.contains("chapter-copy")) return box(chapterTops[0] + 100, 320, 60, 760);
      if (this.classList.contains("stage-pin")) return box(0, 900, 60, 1320);
      return box(0, 0);
    });
  }
  /** The first chapter is two screens tall, so the chapter with this number begins a screen further down. */
  const topOf = (index: number) => (index === 0 ? 0 : (index + 1) * 900);
  /** Scrolls the page so that the chapter with this number begins `below` pixels under the top of the window. */
  function scrollTo(index: number, below = 0) {
    scrolled = topOf(index) - windowBox.top - below;
    layOut(headings.map((_, each) => topOf(each) - scrolled));
    fireEvent.scroll(window);
  }
  /** Scrolls the page by this many pixels from its top. */
  function scrollBy(pixels: number) {
    scrolled = pixels;
    layOut(headings.map((_, each) => topOf(each) - scrolled));
    fireEvent.scroll(window);
  }
  const scenes = () => [...document.querySelectorAll<HTMLElement>(".stage-pinned .scene")];
  const frames = () => Promise.all(scenes().map((scene) => openFrame(scene.querySelector("iframe")!)));
  const shown = async () => (await frames()).map((frame) => frame.asked.get("scene"));
  const figure = () => document.querySelector<HTMLElement>(".stage-figure")!;

  function renderWide() {
    screens.wide();
    scrolled = 0;
    layOut(headings.map((_, each) => topOf(each)));
    return render(<Page />);
  }

  /** Gives the window and what holds a workspace their sizes, which the test browser does not work out. */
  function size() {
    const sizes = (element: HTMLElement) =>
      element.classList.contains("stage-figure") ? { offsetWidth: 800, offsetLeft: 520, offsetTop: 80 }
        : element.classList.contains("window") ? { offsetHeight: 532 }
        : element.classList.contains("scene-film") ? { clientWidth: 800, clientHeight: 500 }
          : element === document.documentElement ? { clientWidth: 1440 }
            : {};
    for (const property of ["offsetWidth", "offsetHeight", "offsetLeft", "offsetTop", "clientWidth", "clientHeight"] as const) {
      vi.spyOn(HTMLElement.prototype, property, "get").mockImplementation(function (this: HTMLElement) {
        return (sizes(this) as Record<string, number>)[property] ?? 0;
      });
    }
  }

  it("shows Reviewonator itself: a frame that runs the workspace on the sample pull request", async () => {
    renderWide();
    const [first] = await frames();

    expect(first.element).toHaveAttribute("title", "Reviewonator on a sample pull request");
    expect(new URL(first.element.src).pathname).toMatch(/\/workspace\/index\.html$/);
    expect(Object.fromEntries(first.asked)).toMatchObject({ scene: "hero", playback: "playing", theme: "system", palette: "copper" });
    expect(screen.getByRole("button", { name: "Previous step" })).toBeDisabled();
    expect(screen.getByText(/Reviewonator itself, playing a review of a sample pull request\. Nothing is sent anywhere\./)).toBeVisible();
  });

  it("shows every scene as a picture with a name, and lets nothing in it be reached", async () => {
    renderWide();
    const [first, second] = await frames();

    expect(screen.getByRole("img", { name: /a finding under the line it is about, and the reviewer's private discussion/ })).toBe(scenes()[0]);
    expect(screen.getByRole("img", { name: /the reviewer types \/rr and the number of a pull request/ })).toBe(scenes()[1]);
    for (const frame of [first, second]) {
      expect(frame.element.closest("[inert]")).not.toBeNull();
      expect(frame.element).toHaveAttribute("tabindex", "-1");
    }
    // The scene that has the window is a picture too, not only the ones that wait.
    scrollTo(1);
    await waitFor(async () => expect(await shown()).toEqual(["hero", "start", "briefing"]));
    expect(scenes().map((scene) => scene.querySelector("[inert] iframe") !== null)).toEqual([true, true, true]);
  });

  it("lays a pane of the page over the window, so a finger on it scrolls the page and nothing in the workspace", async () => {
    renderWide();
    await frames();

    // Safari on a phone lets a finger scroll what scrolls under it in the frame, whatever the page says of the
    // frame. So the finger has to land on the page: on a part of it that is over every scene and can be reached.
    const pane = paneOf(document.querySelector(".stage-pinned")!);
    expect(pane).toHaveAttribute("aria-hidden", "true");
    expect(pane.closest("[inert]")).toBeNull();
    expect(scenes().map((scene) => Boolean(scene.compareDocumentPosition(pane) & Node.DOCUMENT_POSITION_FOLLOWING))).toEqual([true, true]);
    expect(readFileSync("site/styles.css", "utf8")).toMatch(/\.window-pane \{ position: absolute; inset: 0; z-index: 1; \}/);
  });

  it("keeps the scenes beside the one in view ready, so no workspace loads in front of the visitor", async () => {
    renderWide();
    expect(await shown()).toEqual(["hero", "start"]);
    // The scene that waits is cut away whole: nothing of it shows.
    expect(scenes().map((scene) => scene.style.clipPath)).toEqual(["", "inset(100% 0 0 0)"]);

    scrollTo(2);
    await waitFor(async () => expect(await shown()).toEqual(["start", "briefing", "discussion"]));
    expect(scenes().map((scene) => scene.style.clipPath)).toEqual(["", "", "inset(100% 0 0 0)"]);
  });

  it("begins the next scene on the line where its chapter begins", async () => {
    renderWide();

    // The fifth chapter begins 100px below the top of the window, so its scene covers all but those 100px.
    scrollTo(4, 100);
    await waitFor(async () => expect(await shown()).toEqual(["discussion", "comment", "decisions"]));
    const [above, below] = scenes();

    expect(above.style.clipPath).toBe("");
    expect(below.style.clipPath).toBe("inset(100px 0 0 0)");
    expect(document.querySelector<HTMLElement>(".seam-edge")!.style.transform).toBe("translate3d(0, 100px, 0)");
  });

  it("has the next scene cut at its line within the frame in which the line moved", () => {
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const painted: FrameRequestCallback[] = [];
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((frame) => painted.push(frame));
    renderWide();
    try {
      // As in a browser: nothing waits for the page to settle, and the frame is painted when its callbacks return.
      environment.IS_REACT_ACT_ENVIRONMENT = false;
      scrollTo(2, 200);
      painted.splice(0).forEach((frame) => frame(0));

      expect(scenes()).toHaveLength(3);
      expect(scenes().map((scene) => scene.style.clipPath)).toEqual(["", "inset(200px 0 0 0)", "inset(100% 0 0 0)"]);
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it("plays the scene that has the window and holds the others", async () => {
    renderWide();
    const [first, second] = await frames();
    expect(second.asked.get("playback")).toBe("paused");

    scrollTo(1);
    await waitFor(() => expect(last(second.told, "playback")).toBe("playing"));
    expect(last(first.told, "playback")).toBe("paused");
  });

  it("holds the scene in view while the visitor has paused it", async () => {
    renderWide();
    const [first] = await frames();

    fireEvent.click(screen.getByRole("button", { name: "Pause the demonstration" }));
    await waitFor(() => expect(last(first.told, "playback")).toBe("paused"));

    fireEvent.click(screen.getByRole("button", { name: "Play the demonstration" }));
    await waitFor(() => expect(last(first.told, "playback")).toBe("playing"));
  });

  it("tells a workspace that has just opened what changed while it was loading", async () => {
    renderWide();
    const [, second] = await frames();
    scrollTo(1);
    await waitFor(() => expect(last(second.told, "playback")).toBe("playing"));
    second.told.length = 0;

    second.say({ ready: true });
    await waitFor(() => expect(second.told).toEqual([{ playback: "playing", theme: "system", palette: "copper" }]));
  });

  it("turns the camera to the part of the workspace a scene looks at, and back to all of it", async () => {
    size();
    renderWide();
    scrollTo(1);
    await waitFor(async () => expect(await shown()).toEqual(["hero", "start", "briefing"]));
    const second = (await frames())[1];
    // A window of 800 by 500 pixels shows the workspace as it is laid out at the width of a desk.
    const laidOut = frameSize({ width: 800, height: 500 });
    expect(second.element.style).toMatchObject({ width: "1440px", height: "900px", transform: `translate(0px, 0px) scale(${laidOut.scale})` });

    const terminal = { left: 380, top: 360, width: 680, height: 180 };
    second.say({ camera: terminal });
    const { x, y, scale } = cameraTransform(laidOut, terminal);
    await waitFor(() => expect(second.element.style.transform).toBe(`translate(${x}px, ${y}px) scale(${scale})`));
    expect(scale).toBe(1);

    second.say({ camera: null });
    await waitFor(() => expect(second.element.style.transform).toBe(`translate(0px, 0px) scale(${laidOut.scale})`));
  });

  it("opens with the window in the middle of the screen, under the first words, and brings it to its side as they scroll away", async () => {
    size();
    renderWide();
    const stage = document.querySelector<HTMLElement>(".stage-pinned")!;
    // The first words end 420 pixels down the page, and the window begins 32 pixels under them. The screen is
    // 900 pixels high and keeps 40 pixels of air under the window, which stays 80 pixels under its top.
    const pose = (pixels: number) =>
      heroPose({ figure: { left: 580, top: 80, width: 800, height: 532 }, screen: 1440, margin: 60, top: 452, room: 900 - 452 - 40, scrolled: pixels });

    const opening = pose(0);
    expect(figure().style.transform).toBe(`translate(${opening.x}px, ${opening.y}px) scale(${opening.scale})`);
    // All of the window is on the screen under the words: it is 532 pixels high where it stays.
    expect(452 + 532 * opening.scale).toBeCloseTo(900 - 40);
    expect(stage.style.getPropertyValue("--settled")).toBe("0");
    // The scene of the next chapter is in the page already. It is cut away whole, however small the window is shown.
    expect(scenes().map((scene) => scene.style.clipPath)).toEqual(["", "inset(100% 0 0 0)"]);

    scrollBy(200);
    const onTheWay = pose(200);
    await waitFor(() => expect(figure().style.transform).toBe(`translate(${onTheWay.x}px, ${onTheWay.y}px) scale(${onTheWay.scale})`));

    scrollBy(388);
    await waitFor(() => expect(figure().style.transform).toBe(""));
    expect(stage.style.getPropertyValue("--settled")).toBe("1");
  });

  it("shows all of the workspace on the way there, and gives the window to the camera of the scene when it has arrived", async () => {
    size();
    renderWide();
    const [first] = await frames();
    const laidOut = frameSize({ width: 800, height: 500 });
    const finding = { left: 380, top: 120, width: 740, height: 480 };

    first.say({ camera: finding });
    await new Promise((done) => setTimeout(done, 30));
    expect(first.element.style.transform).toBe(`translate(0px, 0px) scale(${laidOut.scale})`);

    scrollBy(388);
    const { x, y, scale } = cameraTransform(laidOut, finding);
    await waitFor(() => expect(first.element.style.transform).toBe(`translate(${x}px, ${y}px) scale(${scale})`));
  });

  it("goes through the chapters from its buttons, and stops at the further words of the first one", async () => {
    const scrolledTo = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    renderWide();
    await userEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(scrolledTo.mock.contexts.at(-1)).toBe(screen.getByRole("heading", { name: "Each finding on its own line" }).closest(".chapter-more"));

    // The visitor is at those words now: a screen down the first chapter.
    scrollBy(900);
    await waitFor(() => expect(screen.getByRole("button", { name: "Previous step" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(scrolledTo.mock.contexts.at(-1)).toBe(chapter("It starts in your terminal"));

    await userEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(scrolledTo.mock.contexts.at(-1)).toBe(chapter("AI review, human decision."));

    scrollTo(headings.length - 1);
    await waitFor(() => expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled());
  });

  it("gives the workspace the colours of the page, and tells it when the visitor changes them", async () => {
    localStorage.setItem("reviewonator-page", JSON.stringify({ theme: "dark", palette: "slate" }));
    renderWide();
    const [first] = await frames();
    expect(Object.fromEntries(first.asked)).toMatchObject({ theme: "dark", palette: "slate" });

    const colours = within(screen.getByRole("group", { name: "Colour scheme of this page" }));
    fireEvent.click(colours.getByRole("button", { name: "Light" }));
    await waitFor(() => expect(last(first.told, "theme")).toBe("light"));
    expect(last(first.told, "palette")).toBe("slate");
  });

  it("shows every scene at its end, where it stays, to a visitor who asked for less motion", async () => {
    askForLessMotion(true);
    size();
    renderWide();
    const [first, second] = await frames();

    expect([first, second].map((frame) => frame.asked.get("playback"))).toEqual(["still", "still"]);
    expect(screen.queryByRole("button", { name: /the demonstration/ })).not.toBeInTheDocument();
    // The window does not travel: it is at its side from the start, with the camera where the scene ends.
    expect(figure().style.transform).toBe("");
    expect(document.querySelector(".stage-pinned")).not.toHaveAttribute("data-opening");
    const finding = { left: 380, top: 120, width: 740, height: 480 };
    first.say({ camera: finding });
    const { x, y, scale } = cameraTransform(frameSize({ width: 800, height: 500 }), finding);
    await waitFor(() => expect(first.element.style.transform).toBe(`translate(${x}px, ${y}px) scale(${scale})`));
  });
});

describe("the windows under their chapters on a narrow screen", () => {
  const frameOf = (heading: string) => chapter(heading).querySelector("iframe");

  it("opens a workspace only for a chapter that is near the screen", async () => {
    const view = watchTheScreen();
    try {
      screens.phone();
      render(<Page />);
      expect(document.querySelectorAll("iframe")).toHaveLength(0);

      act(() => view.bringIntoView(chapter("Ask before you decide")));
      const frame = await openFrame(frameOf("Ask before you decide")!);
      expect(Object.fromEntries(frame.asked)).toMatchObject({ scene: "discussion", playback: "playing" });
      expect(document.querySelectorAll("iframe")).toHaveLength(1);
    } finally {
      view.restore();
    }
  });

  it("has a window for each chapter, a picture with a name that nothing in can be reached", async () => {
    const view = watchTheScreen();
    try {
      screens.phone();
      render(<Page />);
      for (const heading of headings) act(() => view.bringIntoView(chapter(heading)));

      const asked = await Promise.all(headings.map(async (heading) => (await openFrame(frameOf(heading)!)).asked));
      expect(asked.map((each) => each.get("scene"))).toEqual(sceneNames);
      expect(headings.map((heading) => frameOf(heading)!.closest("[inert]") !== null)).toEqual(headings.map(() => true));
      // Over each window lies a pane of the page, which a finger can reach: it scrolls the page from there.
      expect(headings.map((heading) => paneOf(chapter(heading))?.closest("[inert]"))).toEqual(headings.map(() => null));
      expect(within(chapter("Add what the AI missed")).getByRole("img")).toHaveAccessibleName(/presses the plus beside a line of the diff/);
    } finally {
      view.restore();
    }
  });

  it("puts the further words of the first chapter under its window", () => {
    screens.phone();
    render(<Page />);
    const [words, window, more] = [...chapter(headings[0]).children];

    expect(within(words as HTMLElement).getByRole("heading", { level: 1 })).toBeVisible();
    expect(window).toHaveClass("chapter-figure");
    expect(within(more as HTMLElement).getByRole("heading", { name: "Each finding on its own line" })).toBeVisible();
    expect(more).toHaveAttribute("id", "findings");
  });

  it("holds a scene the visitor paused", async () => {
    const view = watchTheScreen();
    try {
      screens.phone();
      render(<Page />);
      act(() => view.bringIntoView(chapter(headings[0])));
      const hero = await openFrame(frameOf(headings[0])!);

      fireEvent.click(within(chapter(headings[0])).getByRole("button", { name: "Pause the demonstration" }));
      await waitFor(() => expect(last(hero.told, "playback")).toBe("paused"));
    } finally {
      view.restore();
    }
  });

  it("shows every scene at its end, with no pause button, to a visitor who asked for less motion", async () => {
    const view = watchTheScreen();
    try {
      screens.phone();
      askForLessMotion(true);
      render(<Page />);
      act(() => view.bringIntoView(chapter(headings[3])));

      expect((await openFrame(frameOf(headings[3])!)).asked.get("playback")).toBe("still");
      expect(screen.queryByRole("button", { name: /the demonstration/ })).not.toBeInTheDocument();
    } finally {
      view.restore();
    }
  });
});
