import { ChevronDown, ChevronUp, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { Appearance } from "../appearance";
import { useMediaQuery } from "../useMediaQuery";
import type { Playback, SceneName } from "../workspace/scenes";
import { heroPose } from "./frame";
import { activeScene, seamInsets, visibleScenes } from "./seam";
import { Window } from "./Window";
import { WorkspaceFrame } from "./WorkspaceFrame";

export type Chapter = {
  id: string;
  /** The scene of the workspace beside the chapter. */
  scene: SceneName;
  /** What the scene shows, in a sentence, for a visitor who cannot see it. */
  picture: string;
  content: ReactNode;
  /** More words beside the same scene, a screen further down, with a place of their own in the page. */
  more?: { id: string; content: ReactNode };
};

type StageProps = {
  chapters: Chapter[];
  appearance: Appearance;
  /** True for a visitor who asked for less motion: every scene then shows its end and stands still. */
  reduced: boolean;
  paused: boolean;
  onPausedChange: (paused: boolean) => void;
  /** The places of the page a visitor steps through: every chapter, and the further words of one that has them. */
  stops: string[];
  /** Scrolls to a stop. */
  onOpen: (stop: number) => void;
};

/**
 * The chapters of the page, each with a scene of the workspace: Reviewonator itself, played as a film. On a wide
 * screen one window stays in view beside the chapters and the line between two chapters runs through it; on a
 * narrow one every scene stands under its chapter.
 */
export function Stage({ chapters, appearance }: { chapters: Chapter[]; appearance: Appearance }) {
  const [paused, setPaused] = useState(false);
  const pinned = useMediaQuery("(min-width: 1240px) and (min-height: 600px)");
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const stops = chapters.flatMap((chapter) => (chapter.more ? [chapter.id, chapter.more.id] : [chapter.id]));
  const onOpen = (stop: number) => {
    document.getElementById(stops[Math.min(Math.max(stop, 0), stops.length - 1)])
      ?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  };
  const props = { chapters, appearance, reduced, paused, onPausedChange: setPaused, stops, onOpen };

  return pinned ? <PinnedStage {...props} /> : <StackedStage {...props} />;
}

function PauseButton({ paused, onPausedChange }: Pick<StageProps, "paused" | "onPausedChange">) {
  return (
    <button type="button" aria-label={paused ? "Play the demonstration" : "Pause the demonstration"} onClick={() => onPausedChange(!paused)}>
      {paused ? <Play aria-hidden="true" size={16} /> : <Pause aria-hidden="true" size={16} />}
    </button>
  );
}

/** A scene as the page holds it: a picture with a name, and nothing in it that a visitor can reach. */
function Film({ chapter, playback, appearance, whole }: { chapter: Chapter; playback: Playback; appearance: Appearance; whole?: boolean }) {
  return (
    <div className="scene-film" inert>
      <WorkspaceFrame scene={chapter.scene} playback={playback} appearance={appearance} whole={whole} />
    </div>
  );
}

function PinnedStage({ chapters, appearance, reduced, paused, onPausedChange, stops, onOpen }: StageProps) {
  const [active, setActive] = useState(0);
  /** The stop the visitor is at: the last one that begins above the middle of the screen. */
  const [stop, setStop] = useState(0);
  /** False while the window is on its way from the middle of the first screen to its side. */
  const [arrived, setArrived] = useState(reduced);
  // The scenes that are in the page: those that can be seen, and the ones beside the scene in view.
  const [ready, setReady] = useState([0, 1]);
  const [onScreen, setOnScreen] = useState(true);
  const stage = useRef<HTMLElement>(null);
  const pin = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const edge = useRef<HTMLDivElement>(null);
  const chapterElements = useRef<Array<HTMLElement | null>>([]);
  const sceneElements = useRef<Array<HTMLDivElement | null>>([]);
  /** How far from its top each scene is cut. Until the page is measured, only the first scene shows. */
  const insets = useRef<number[]>([]);
  const height = useRef(Infinity);

  /** Cuts a scene at the line where its chapter begins. A scene that has just come into the page is cut at once. */
  const cut = (scene: HTMLDivElement | null, index: number) => {
    sceneElements.current[index] = scene;
    const inset = insets.current[index] ?? (index === 0 ? 0 : height.current);
    // A scene whose line has not reached the window is cut away whole, at whatever size the window is shown:
    // under the first words of the page it is smaller than where it stays.
    if (scene) scene.style.clipPath = inset <= 0 ? "" : inset >= height.current ? "inset(100% 0 0 0)" : `inset(${inset}px 0 0 0)`;
  };

  useEffect(() => {
    let frame = 0;
    /** The window begins in the middle of the screen, under the first words, and goes to the side with the first scroll. */
    const pose = (around: DOMRect) => {
      const first = chapterElements.current[0];
      if (!figure.current || !pin.current || !first) return;
      // Before the page is laid out there is nothing to measure, and the window is where its styles put it.
      const wide = figure.current.offsetWidth;
      setArrived(reduced || wide === 0);
      if (reduced || wide === 0) return;
      const words = first.querySelector(".chapter-copy")!.getBoundingClientRect();
      // The window begins a little under the words, and the screen keeps some air under it.
      const top = words.bottom - around.top + 32;
      const { x, y, scale, settled } = heroPose({
        figure: {
          left: pin.current.getBoundingClientRect().left + figure.current.offsetLeft,
          top: figure.current.offsetTop,
          width: wide,
          height: figure.current.querySelector<HTMLElement>(".window")!.offsetHeight,
        },
        screen: document.documentElement.clientWidth,
        margin: words.left,
        top,
        room: window.innerHeight - top - 40,
        scrolled: Math.max(-around.top, 0),
      });
      figure.current.style.transform = settled === 1 ? "" : `translate(${x}px, ${y}px) scale(${scale})`;
      // What waits for the window to be at its side comes in with it: its controls, and the words beside it.
      stage.current!.style.setProperty("--settled", String(settled));
      setArrived(settled === 1);
    };
    const place = () => {
      frame = 0;
      if (!viewport.current || !stage.current) return;
      const around = stage.current.getBoundingClientRect();
      pose(around);
      const box = viewport.current.getBoundingClientRect();
      // Before the page is laid out there is nothing to measure.
      if (box.height === 0) return;
      insets.current = seamInsets(box, chapterElements.current.map((chapter) => chapter?.getBoundingClientRect().top ?? 0));
      height.current = box.height;
      sceneElements.current.forEach(cut);
      // The line where the next scene begins, drawn only while it crosses the window.
      const crossing = insets.current.find((inset) => inset > 0 && inset < box.height);
      if (edge.current) {
        edge.current.style.visibility = crossing === undefined ? "hidden" : "";
        edge.current.style.transform = `translate3d(0, ${crossing ?? 0}px, 0)`;
      }
      const scene = activeScene(box, insets.current);
      // A workspace takes a moment to open. The scenes beside the one in view open before the visitor gets to them.
      const wanted = [...new Set([scene - 1, ...visibleScenes(box, insets.current), scene + 1])]
        .filter((index) => index >= 0 && index < chapters.length)
        .sort((one, other) => one - other);
      setReady((before) => (before.join() === wanted.join() ? before : wanted));
      setActive(scene);
      setOnScreen(around.bottom > 0 && around.top < window.innerHeight);
      const begun = stops.map((id) => document.getElementById(id)!.getBoundingClientRect().top <= window.innerHeight / 2);
      setStop(Math.max(begun.lastIndexOf(true), 0));
    };
    const schedule = () => {
      // A scene is cut at its line within the frame in which the line moved, so no frame shows it whole.
      if (!frame) frame = requestAnimationFrame(() => flushSync(place));
    };
    place();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [chapters.length, stops.join(), reduced]);

  // Only the scene that has the window plays. The others hold what they show: a scene that comes in has not
  // begun, and a scene that is being covered does not go on behind the line.
  const playback = (index: number): Playback =>
    reduced ? "still" : index !== active || paused || !onScreen ? "paused" : "playing";

  return (
    <section className="stage stage-pinned" data-opening={reduced ? undefined : ""} ref={stage} aria-label="What Reviewonator does">
      {chapters.map((chapter, index) => (
        <article key={chapter.id} id={chapter.id} className="chapter" ref={(element) => { chapterElements.current[index] = element; }}>
          <div className="chapter-part"><div className="chapter-copy">{chapter.content}</div></div>
          {chapter.more && (
            <div id={chapter.more.id} className="chapter-part chapter-more"><div className="chapter-copy">{chapter.more.content}</div></div>
          )}
        </article>
      ))}
      <div className="stage-track">
        <div className="stage-pin" ref={pin}>
          <div className="stage-figure" ref={figure}>
            <Window>
              <div className="window-viewport" ref={viewport}>
                {ready.map((index) => (
                  <div key={index} className="scene" role="img" aria-label={chapters[index].picture} ref={(element) => cut(element, index)}>
                    {/* On its way the window shows all of the workspace. At its side, the camera of the scene takes over. */}
                    <Film chapter={chapters[index]} playback={playback(index)} appearance={appearance} whole={index === 0 && !arrived} />
                  </div>
                ))}
                <div className="seam-edge" ref={edge} aria-hidden="true" />
              </div>
            </Window>
            <div className="stage-controls">
              <p className="stage-caption">Reviewonator itself, playing a review of a sample pull request. Nothing is sent anywhere.</p>
              <div role="group" aria-label="The demonstration in the window">
                {!reduced && <PauseButton paused={paused} onPausedChange={onPausedChange} />}
                <button type="button" aria-label="Previous step" disabled={stop === 0} onClick={() => onOpen(stop - 1)}>
                  <ChevronUp aria-hidden="true" size={18} />
                </button>
                <button type="button" aria-label="Next step" disabled={stop === stops.length - 1} onClick={() => onOpen(stop + 1)}>
                  <ChevronDown aria-hidden="true" size={18} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function StackedStage({ chapters, ...props }: StageProps) {
  return (
    <section className="stage stage-stacked" aria-label="What Reviewonator does">
      {chapters.map((chapter) => (
        <article key={chapter.id} id={chapter.id} className="chapter">
          <div className="chapter-copy">{chapter.content}</div>
          <StackedScene chapter={chapter} {...props} />
          {chapter.more && <div id={chapter.more.id} className="chapter-copy chapter-more">{chapter.more.content}</div>}
        </article>
      ))}
    </section>
  );
}

/**
 * A scene under its chapter. Its workspace opens when the chapter comes near the screen and closes when it is
 * far away again, and it plays only while it is on the screen.
 */
function StackedScene({ chapter, appearance, reduced, paused, onPausedChange }: Pick<StageProps, "appearance" | "reduced" | "paused" | "onPausedChange"> & { chapter: Chapter }) {
  const figure = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [onScreen, setOnScreen] = useState(false);

  useEffect(() => {
    if (!figure.current || typeof IntersectionObserver !== "function") return;
    const nearby = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: "60% 0px" });
    const seen = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.25 });
    nearby.observe(figure.current);
    seen.observe(figure.current);
    return () => {
      nearby.disconnect();
      seen.disconnect();
    };
  }, []);

  return (
    <div className="chapter-figure" ref={figure}>
      <Window>
        <div className="scene" role="img" aria-label={chapter.picture}>
          {near && <Film chapter={chapter} playback={reduced ? "still" : !onScreen ? "waiting" : paused ? "paused" : "playing"} appearance={appearance} />}
        </div>
      </Window>
      {!reduced && (
        <div className="stage-controls">
          <div role="group" aria-label="The demonstration in the window">
            <PauseButton paused={paused} onPausedChange={onPausedChange} />
          </div>
        </div>
      )}
    </div>
  );
}
