import { ChevronDown, ChevronUp, Pause, Play } from "lucide-react";
import { useEffect, useReducer, useRef, useState, type Dispatch, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { decide, startingDemo, type Demo, type DemoAction } from "../demo";
import { useMediaQuery } from "../useMediaQuery";
import { scenes } from "./scenes";
import { activeScene, seamInsets, visibleScenes } from "./seam";
import type { Playback } from "./useLoop";
import { Window } from "./Window";

export type Chapter = { id: string; content: ReactNode };

type StageProps = {
  chapters: Chapter[];
  dark: boolean;
  demo: Demo;
  dispatch: Dispatch<DemoAction>;
  /** True for a visitor who asked for less motion: every scene then shows its last step and stands still. */
  reduced: boolean;
  paused: boolean;
  onPausedChange: (paused: boolean) => void;
  /** Scrolls to a chapter. */
  onOpen: (index: number) => void;
};

/**
 * The chapters of the page, each with a scene of the workspace. On a wide screen one window stays in view beside
 * the chapters and the line between two chapters runs through it; on a narrow one every scene stands under its
 * chapter, in full.
 */
export function Stage({ chapters, dark }: { chapters: Chapter[]; dark: boolean }) {
  const [demo, dispatch] = useReducer(decide, startingDemo);
  const [paused, setPaused] = useState(false);
  const pinned = useMediaQuery("(min-width: 960px) and (min-height: 560px)");
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const onOpen = (index: number) => {
    document.getElementById(chapters[Math.min(Math.max(index, 0), chapters.length - 1)].id)
      ?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  };
  const props = { chapters, dark, demo, dispatch, reduced, paused, onPausedChange: setPaused, onOpen };

  return pinned ? <PinnedStage {...props} /> : <StackedStage {...props} />;
}

function PauseButton({ paused, onPausedChange }: Pick<StageProps, "paused" | "onPausedChange">) {
  return (
    <button type="button" aria-label={paused ? "Play the demonstration" : "Pause the demonstration"} onClick={() => onPausedChange(!paused)}>
      {paused ? <Play aria-hidden="true" size={16} /> : <Pause aria-hidden="true" size={16} />}
    </button>
  );
}

function PinnedStage({ chapters, dark, demo, dispatch, reduced, paused, onPausedChange, onOpen }: StageProps) {
  const [active, setActive] = useState(0);
  // Only the scenes that can be seen are in the page: the one that lies open and the one that cuts into it.
  const [visible, setVisible] = useState([0]);
  const [onScreen, setOnScreen] = useState(true);
  const stage = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const edge = useRef<HTMLDivElement>(null);
  const chapterElements = useRef<Array<HTMLElement | null>>([]);
  const sceneElements = useRef<Array<HTMLDivElement | null>>([]);
  const insets = useRef<number[]>([]);

  /** Cuts a scene at the line where its chapter begins. A scene that has just come into the page is cut at once. */
  const cut = (scene: HTMLDivElement | null, index: number) => {
    sceneElements.current[index] = scene;
    const inset = insets.current[index] ?? 0;
    if (scene) scene.style.clipPath = inset > 0 ? `inset(${inset}px 0 0 0)` : "";
  };

  useEffect(() => {
    let frame = 0;
    const place = () => {
      frame = 0;
      if (!viewport.current || !stage.current) return;
      const box = viewport.current.getBoundingClientRect();
      // Before the page is laid out there is nothing to measure.
      if (box.height === 0) return;
      insets.current = seamInsets(box, chapterElements.current.map((chapter) => chapter?.getBoundingClientRect().top ?? 0));
      sceneElements.current.forEach(cut);
      // The line where the next scene begins, drawn only while it crosses the window.
      const crossing = insets.current.find((inset) => inset > 0 && inset < box.height);
      if (edge.current) {
        edge.current.style.visibility = crossing === undefined ? "hidden" : "";
        edge.current.style.transform = `translate3d(0, ${crossing ?? 0}px, 0)`;
      }
      const seen = visibleScenes(box, insets.current);
      setVisible((before) => (before.join() === seen.join() ? before : seen));
      setActive(activeScene(box, insets.current));
      const around = stage.current.getBoundingClientRect();
      setOnScreen(around.bottom > 0 && around.top < window.innerHeight);
    };
    const schedule = () => {
      // A scene that comes into the window is put into the page within the frame, so no frame shows a gap for it.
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
  }, []);

  // Only the scene that has the window plays. The other one that can be seen holds what it shows: a scene that
  // comes in has not begun, and a scene that is being covered does not start over in front of the visitor.
  const playback = (index: number): Playback =>
    reduced ? "still" : index !== active || paused || !onScreen ? "paused" : "playing";

  return (
    <section className="stage stage-pinned" ref={stage} aria-label="What Reviewonator does">
      {chapters.map((chapter, index) => (
        <article key={chapter.id} id={chapter.id} className="chapter" ref={(element) => { chapterElements.current[index] = element; }}>
          <div className="chapter-copy">{chapter.content}</div>
        </article>
      ))}
      <div className="stage-track">
        <div className="stage-pin">
          <div className="stage-figure">
            <Window dark={dark}>
              <div className="window-viewport" ref={viewport}>
                {visible.map((index) => {
                  const { Scene } = scenes[index];
                  return (
                    <div key={index} className="scene" ref={(element) => cut(element, index)} inert={index !== active}>
                      <Scene playback={playback(index)} demo={demo} dispatch={dispatch} onOpenPublish={() => onOpen(chapters.length - 1)} />
                    </div>
                  );
                })}
                <div className="seam-edge" ref={edge} aria-hidden="true" />
              </div>
            </Window>
            <div className="stage-controls" role="group" aria-label="The demonstration in the window">
              {!reduced && <PauseButton paused={paused} onPausedChange={onPausedChange} />}
              <button type="button" aria-label="Previous step" disabled={active === 0} onClick={() => onOpen(active - 1)}>
                <ChevronUp aria-hidden="true" size={18} />
              </button>
              <button type="button" aria-label="Next step" disabled={active === chapters.length - 1} onClick={() => onOpen(active + 1)}>
                <ChevronDown aria-hidden="true" size={18} />
              </button>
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
      {chapters.map((chapter, index) => (
        <article key={chapter.id} id={chapter.id} className="chapter">
          <div className="chapter-copy">{chapter.content}</div>
          <StackedScene index={index} last={chapters.length - 1} {...props} />
        </article>
      ))}
    </section>
  );
}

/** A scene under its chapter. It plays only while it is on the screen. */
function StackedScene({ index, last, dark, demo, dispatch, reduced, paused, onPausedChange, onOpen }: Omit<StageProps, "chapters"> & { index: number; last: number }) {
  const figure = useRef<HTMLDivElement>(null);
  const [onScreen, setOnScreen] = useState(false);
  const { Scene, loops } = scenes[index];

  useEffect(() => {
    if (!figure.current || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.25 });
    observer.observe(figure.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="chapter-figure" ref={figure}>
      <Window dark={dark}>
        <div className="scene">
          <Scene
            playback={reduced ? "still" : !onScreen ? "waiting" : paused ? "paused" : "playing"}
            demo={demo}
            dispatch={dispatch}
            onOpenPublish={() => onOpen(last)}
          />
        </div>
      </Window>
      {loops && !reduced && (
        <div className="stage-controls">
          <PauseButton paused={paused} onPausedChange={onPausedChange} />
        </div>
      )}
    </div>
  );
}
