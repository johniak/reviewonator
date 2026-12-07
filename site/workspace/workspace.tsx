import { createRoot } from "react-dom/client";
import type { Palette, ThemePreference } from "../../src/domain/preferences";
import { ReviewSession } from "../../src/server/session";
import { App } from "../../web/App";
import { PREFERENCES_ELEMENT_ID, readPreferences } from "../../web/preferences";
import { applyStoredTheme } from "../../web/theme";
import { agent } from "./agent";
import { serveInPage, type InPageServer } from "./inPageServer";
import { loadSample, SampleHost } from "./sample";
import { scenes, type Hands, type Playback, type Scene, type SceneName } from "./scenes";

export type Appearance = { theme: ThemePreference; palette: Palette };

/** A part of the workspace, in pixels of the workspace's own layout. */
export type Shot = { left: number; top: number; width: number; height: number };

/** What the workspace tells the page around it: that it is open, and where the camera of the scene looks. */
export type News = { ready: true } | { camera: Shot | null };

export type WorkspaceOptions = {
  scene: SceneName;
  playback?: Playback;
  /** The colours of the page around the workspace. Without them the workspace follows the system. */
  appearance?: Appearance;
  /** Stretches every pause of a scene. A test passes 0. */
  pace?: number;
  report?: (news: News) => void;
};

export type Workspace = {
  play(playback: Playback): void;
  appear(appearance: Appearance): void;
  close(): void;
  session(): ReviewSession;
  host(): SampleHost;
};

/** How far under the top of what scrolls a part stands when it is brought to the start: the room `scrollWithinPanel` in web/App.tsx leaves. */
const startOffset = 70;

/** Thrown inside a step of a scene that was opened anew meanwhile. */
const stale = new Error("The scene was opened anew.");
/** How long the pointer takes to a control, and the camera to a part of the workspace. The stylesheet agrees. */
const pointerTravel = 520;
const cameraTravel = 700;
const writeValue = (field: HTMLTextAreaElement, value: string) =>
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
const sleep = (milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds));

/**
 * Runs Reviewonator in `container`: the real application over a real session of the sample pull request, with
 * the server inside the page. A scene then acts on it as a reviewer and an agent would, with a pointer the
 * visitor can follow. Nobody else can act on it: the page shows it as a film.
 */
export function openWorkspace(container: HTMLElement, options: WorkspaceOptions): Workspace {
  const scene: Scene = scenes[options.scene];
  // The stylesheet of the film knows the scene by its name.
  document.documentElement.dataset.film = options.scene;
  const pace = options.pace ?? 1;
  const report = options.report ?? (() => {});
  const root = createRoot(container);
  const browserScrollTo = Element.prototype.scrollTo;
  const browserScrollIntoView = Element.prototype.scrollIntoView;
  const browserFocus = HTMLElement.prototype.focus;
  const browserSelect = { input: HTMLInputElement.prototype.select, area: HTMLTextAreaElement.prototype.select };
  const browserCursor = Object.getOwnPropertyDescriptor(document, "activeElement");
  /** What the workspace gave the cursor to last. */
  let cursor: Element | null = null;
  const browserObserver = globalThis.IntersectionObserver;
  // The diff asks for the contents of a file when the file comes into view, and the window of a scene that
  // waits its turn is out of view. Told that the browser cannot say what is in view, the diff asks at once.
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  const pointer = document.body.appendChild(Object.assign(document.createElement("div"), { className: "film-pointer" }));
  pointer.setAttribute("aria-hidden", "true");
  let appearance = options.appearance;
  let playback = options.playback ?? "playing";
  let opened!: { session: ReviewSession; host: SampleHost; server: InPageServer };
  /** Each opening of the scene has a number, so a step of an earlier one knows that it is over. */
  let run = 0;
  let step = 0;
  let moving = false;
  let stuck = false;
  let closed = false;

  const still = () => playback === "still" || pace === 0;
  const pause = (milliseconds: number) => sleep(still() ? 0 : milliseconds * pace);

  const empty = (box: DOMRect) => box.width === 0 && box.height === 0;
  /**
   * A browser gives a part it has not drawn an empty box, and the diff draws its comments a moment after its
   * lines. A test browser draws nothing at all, and there every part of the page counts as drawn.
   */
  const isDrawn = (part: Element) => !empty(part.getBoundingClientRect()) || empty(document.documentElement.getBoundingClientRect());

  /**
   * A scene that stands still shows its end and not the way to it: until it is there, the stylesheet of the
   * film keeps the workspace out of sight.
   */
  const develop = () => document.documentElement.toggleAttribute("data-film-developing", playback === "still" && !closed && !stuck && step < scene.steps.length);

  /**
   * Waits until the diff has the contents of its files. It is drawn twice: from the patch at once, and again
   * when the contents have come. A scene begins after that, so nothing it brought into view moves away under it.
   */
  async function drawn(mine: number) {
    for (let waited = 0; waited < 5_000; waited += 20) {
      if (mine !== run) throw stale;
      const files = [...document.querySelectorAll(".context-status")];
      if (files.length > 0 && files.every((file) => file.matches(".context-ready, .context-error"))) return;
      await sleep(20);
    }
    throw new Error("The diff of the workspace did not get the contents of its files.");
  }

  function place(x: number, y: number) {
    pointer.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function handsFor(mine: number): Hands {
    async function appears<T extends Element>(find: () => T | null | undefined): Promise<T> {
      for (let waited = 0; waited < 5_000; waited += 20) {
        if (mine !== run) throw stale;
        const found = find();
        if (found && isDrawn(found)) return found;
        await sleep(20);
      }
      throw new Error("A scene waited for a part of the workspace that did not come.");
    }
    /**
     * Where a part of the workspace is once it has stopped moving: a scroll that glides returns at once, and the
     * workspace answers a click a moment later. The part is looked up each time, because the workspace may draw
     * it anew meanwhile, and what has left the page has no place. A test has no layout to wait for.
     */
    async function settled<T extends Element>(find: () => T | null | undefined): Promise<{ part: T; box: DOMRect }> {
      let part = await appears(find);
      let box = part.getBoundingClientRect();
      for (let waited = 0; pace > 0 && waited < 1_500; waited += 60) {
        await sleep(60);
        const [before, was] = [part, box];
        part = await appears(find);
        box = part.getBoundingClientRect();
        if (part === before && box.top === was.top && box.left === was.left && box.width === was.width && box.height === was.height) break;
      }
      return { part, box };
    }
    /** Scrolls a part of the workspace into view, once it is drawn, and says where it stands then. */
    async function brought<T extends Element>(find: () => T | null | undefined, block: ScrollLogicalPosition = "center") {
      scrollWithin((await settled(find)).part, block);
      return settled(find);
    }
    /** Moves the pointer to a part of the workspace: to its middle, or to where the writing of a field begins. */
    async function reach<T extends Element>(find: () => T | null | undefined, at: "middle" | "start" = "middle"): Promise<T> {
      let { box } = await settled(find);
      // On a narrow screen the workspace is one long page, and what the reviewer presses next may be further down it.
      if (box.top < 0 || box.bottom > window.innerHeight) ({ box } = await brought(find));
      const [x, y] = at === "start"
        ? [box.left + Math.min(box.width / 2, 48), box.top + Math.min(box.height / 2, 22)]
        : [box.left + box.width / 2, box.top + box.height / 2];
      place(x, y);
      await pause(pointerTravel);
      // What the pointer came to may have been drawn anew on its way.
      return appears(find);
    }
    const terminal = () => document.querySelector(".film-terminal");
    /** Adds a line to the conversation in the terminal, behind the mark Claude Code puts before such a line. */
    const say = (kind: string, mark: string, words: string) => {
      const line = Object.assign(document.createElement("p"), { className: kind });
      line.append(Object.assign(document.createElement("b"), { textContent: mark }), ` ${words}`);
      document.querySelector(".film-terminal-lines")!.append(line);
    };
    return {
      agent,
      appears,
      async bring(find, block) {
        await brought(find, block);
      },
      async press(find) {
        await reach(find);
        pointer.dataset.pressing = "";
        await pause(120);
        delete pointer.dataset.pressing;
        const pressed = await appears(find);
        // A browser gives the keyboard to the field of a label that is pressed, so the field itself is pressed.
        const target = pressed.matches("label") ? pressed.querySelector<HTMLElement>("input") ?? pressed : pressed;
        // A click takes the cursor out of the field that had it.
        target.focus();
        target.click();
      },
      async type(find, text) {
        const field = await reach(find, "start");
        // The reviewer clicks into the field before writing.
        field.focus();
        const held = field.value;
        const write = (value: string) => {
          writeValue(field, value);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        };
        if (still()) return write(held + text);
        for (let length = 1; length <= text.length; length += 1) {
          if (mine !== run) throw stale;
          write(held + text.slice(0, length));
          await pause(24);
        }
      },
      async hover(find) {
        // The diff shows its line controls for the line the pointer moved over.
        (await reach(find)).dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, pointerType: "mouse" }));
      },
      async look(find) {
        const box = find && (await settled(find)).box;
        if (mine !== run) throw stale;
        report({ camera: box ? { left: box.left, top: box.top, width: box.width, height: box.height } : null });
        await pause(cameraTravel);
      },
      terminal: {
        window: terminal,
        async enter(command) {
          const typed = (await appears(terminal)).querySelector(".film-terminal-typed")!;
          for (let length = still() ? command.length : 1; length <= command.length; length += 1) {
            if (mine !== run) throw stale;
            typed.textContent = command.slice(0, length);
            await pause(26);
          }
          await pause(320);
          // Sent, it goes up into the conversation, and the prompt is empty again.
          typed.textContent = "";
          say("film-terminal-said", "\u276F", command);
        },
        async print(line) {
          await appears(terminal);
          say("film-terminal-printed", "\u25CF", line);
        },
        async close() {
          const desk = document.querySelector<HTMLElement>(".film-desk");
          if (!desk) return;
          desk.dataset.leaving = "";
          await pause(280);
          desk.remove();
        },
      },
    };
  }

  const shouldMove = () => !closed && !stuck && step < scene.steps.length && (playback === "playing" || playback === "still");

  /** Takes the steps of the scene one after another, for as long as it may. */
  async function perform() {
    if (moving) return;
    moving = true;
    const mine = run;
    try {
      // A change the workspace does not hear of yet would never reach the screen.
      await opened.server.listening;
      if (step === 0) await drawn(mine);
      while (mine === run && shouldMove()) {
        const { after, run: take } = scene.steps[step];
        if (playback === "playing") {
          await pause(after);
          if (mine !== run || !shouldMove()) break;
        }
        await take(handsFor(mine));
        if (mine === run) step += 1;
      }
    } catch (error) {
      if (error !== stale) {
        stuck = true;
        console.warn(error);
      }
    } finally {
      moving = false;
      develop();
      // The visitor's mind may have changed while this turn was ending.
      if (shouldMove()) void perform();
    }
  }

  function savePreferences(preferences: object) {
    let element = document.getElementById(PREFERENCES_ELEMENT_ID);
    if (!element) {
      element = Object.assign(document.createElement("script"), { id: PREFERENCES_ELEMENT_ID, type: "application/json" });
      document.head.append(element);
    }
    element.textContent = JSON.stringify(preferences);
  }

  /**
   * The terminal a review is started from, drawn as Claude Code draws its screen: its name and the folder, the
   * conversation, the prompt between two lines, and the hint under it. It covers the workspace.
   */
  function showTerminal() {
    const desk = Object.assign(document.createElement("div"), { className: "film-desk" });
    desk.innerHTML = `
      <div class="film-terminal" role="img" aria-label="A terminal with Claude Code">
        <div class="film-terminal-bar"><i></i><i></i><i></i></div>
        <div class="film-terminal-screen">
          <p class="film-terminal-head"><b>Claude Code</b><span>~/widgets</span></p>
          <div class="film-terminal-lines"></div>
          <p class="film-terminal-prompt"><b>\u276F</b> <span class="film-terminal-typed"></span></p>
          <p class="film-terminal-hint">? for shortcuts</p>
        </div>
      </div>`;
    document.body.append(desk);
  }

  function open() {
    run += 1;
    step = 0;
    stuck = false;
    opened?.server.stop();
    cursor = null;
    document.querySelector(".film-desk")?.remove();
    // A scene that stands still does not show the workspace waiting for the host either.
    const host = new SampleHost({ pause: still() ? 0 : 900 * pace });
    const { pullRequest, patch, discussion } = loadSample();
    // In the story of the page nobody has looked at a file yet, so none is marked as viewed and folded.
    const session = new ReviewSession(pullRequest, patch, scene.review, host, discussion, true, [], { early: scene.early });
    opened = { session, host, server: serveInPage(session) };
    savePreferences({ ...appearance, collapsedBriefings: [] });
    applyStoredTheme();
    if (scene.terminal) showTerminal();
    place(window.innerWidth * 0.56, window.innerHeight * 0.62);
    report({ camera: null });
    develop();
    root.render(<App key={run} />);
  }

  /**
   * Scrolls what holds a part of the workspace until the part is in view. The browser's own `scrollIntoView`
   * goes on through the frame and scrolls the page around it, which belongs to the visitor.
   */
  function scrollWithin(target: Element, block: ScrollLogicalPosition = "center") {
    for (let holder = target.parentElement; holder; holder = holder.parentElement) {
      const page = holder === document.documentElement;
      if (!page && !/auto|scroll/.test(getComputedStyle(holder).overflowY)) continue;
      if (holder.scrollHeight <= holder.clientHeight) continue;
      const box = target.getBoundingClientRect();
      const around = page ? { top: 0, height: holder.clientHeight } : holder.getBoundingClientRect();
      const room = around.height - box.height;
      // At the start, a part stands under the toolbar that stays at the top of the diff, as where the workspace scrolls itself.
      const before = block === "start" ? Math.min(startOffset, Math.max(room, 0)) : block === "end" ? room : block === "nearest" ? Math.min(Math.max(box.top - around.top, 0), Math.max(room, 0)) : room / 2;
      holder.scrollTo({ top: holder.scrollTop + box.top - around.top - before, behavior: still() ? "instant" : "smooth" });
    }
  }
  Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
    scrollWithin(this, typeof how === "object" ? how.block : how === false ? "end" : "start");
  };

  // The workspace puts the cursor into a field it opens and on a comment it selects. From inside a frame that
  // takes the keyboard away from the page around it and scrolls that page to the field. So here nothing takes
  // the keyboard: the workspace is told that what it gave the cursor to has it, which is what a dialog asks
  // before it takes the cursor back, and a field one writes in is marked for the stylesheet of the film.
  HTMLElement.prototype.focus = function (this: HTMLElement) {
    cursor?.removeAttribute("data-film-focus");
    cursor = this;
    if (this.matches("textarea, input:not([type=radio], [type=checkbox])")) this.dataset.filmFocus = "";
  };
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => (cursor?.isConnected ? cursor : document.body) });
  // A dialog selects its first field as it opens, and in a browser a field that is selected takes the keyboard too.
  HTMLInputElement.prototype.select = HTMLTextAreaElement.prototype.select = function () {};

  // A scene that stands still does not glide either: what the workspace scrolls to is there at once.
  function glide(allowed: boolean) {
    pointer.toggleAttribute("data-still", !allowed);
    Element.prototype.scrollTo = allowed ? browserScrollTo : function (this: Element, ...where: unknown[]) {
      const [first] = where;
      const target = typeof first === "object" && first !== null ? [{ ...first, behavior: "instant" }] : where;
      return (browserScrollTo as (...where: unknown[]) => void).apply(this, target);
    };
  }

  // Looked at a few times a second until it is there: the workspace has no event for "the page is drawn".
  const watcher = setInterval(() => {
    if (!document.querySelector(".app-shell")) return;
    clearInterval(watcher);
    report({ ready: true });
  }, 120);

  // The sample pull request lives in someone else's namespace on GitHub. No link of the workspace leaves the page.
  const stay = (event: Event) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
    if (link && new URL(link.href, window.location.href).origin !== window.location.origin) event.preventDefault();
  };
  document.addEventListener("click", stay, true);
  document.addEventListener("auxclick", stay, true);

  glide(playback !== "still");
  open();
  void perform();

  return {
    play(next) {
      playback = next;
      glide(next !== "still");
      // A scene begins again when its turn comes again.
      if (next === "waiting" && (step > 0 || moving)) open();
      develop();
      void perform();
    },
    appear(next) {
      appearance = next;
      savePreferences({ ...readPreferences(), ...next });
      const control = [...document.querySelectorAll<HTMLElement>(".theme-switcher button")]
        .find((item) => item.textContent?.toLowerCase() === next.theme);
      if (control && control.getAttribute("aria-pressed") !== "true") control.click();
      applyStoredTheme();
    },
    close() {
      // A step that was on its way ends here, and no other begins.
      closed = true;
      develop();
      run += 1;
      clearInterval(watcher);
      document.removeEventListener("click", stay, true);
      document.removeEventListener("auxclick", stay, true);
      opened.server.stop();
      glide(true);
      Element.prototype.scrollIntoView = browserScrollIntoView;
      HTMLElement.prototype.focus = browserFocus;
      cursor?.removeAttribute("data-film-focus");
      if (browserCursor) Object.defineProperty(document, "activeElement", browserCursor);
      else delete (document as { activeElement?: Element | null }).activeElement;
      HTMLInputElement.prototype.select = browserSelect.input;
      HTMLTextAreaElement.prototype.select = browserSelect.area;
      globalThis.IntersectionObserver = browserObserver;
      root.unmount();
      pointer.remove();
      document.querySelector(".film-desk")?.remove();
      delete document.documentElement.dataset.film;
    },
    session: () => opened.session,
    host: () => opened.host,
  };
}
