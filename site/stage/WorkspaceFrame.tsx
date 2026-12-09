import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Appearance } from "../appearance";
import type { Playback, SceneName } from "../workspace/scenes";
import type { News } from "../workspace/workspace";
import { cameraTransform, frameSize, type FrameSize, type Shot } from "./frame";

type Props = {
  scene: SceneName;
  playback: Playback;
  appearance: Appearance;
  /** True while the window shows all of the workspace, wherever the camera of the scene looks. */
  whole?: boolean;
};

/**
 * Reviewonator itself in a window of the page: a frame with the workspace on the sample pull request, played as
 * a film (`site/workspace`). Its address says how the scene opens, and what changes later is told to the open
 * workspace. The scene says where its camera looks, and the frame is moved and scaled in the window to show it.
 * Nothing in the frame can be reached: whatever holds it is `inert`, and a pane of the page lies over it (`Window`).
 */
export function WorkspaceFrame({ scene, playback, appearance, whole = false }: Props) {
  const id = useId();
  const frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState<FrameSize | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const state = { playback, theme: appearance.theme, palette: appearance.palette };
  const [address] = useState(() => `workspace/index.html?${new URLSearchParams({ frame: id, scene, ...state })}`);
  const latest = useRef(state);
  latest.current = state;
  const told = useRef(state);

  const tell = (message: object) => frame.current?.contentWindow?.postMessage({ workspace: message }, window.location.origin);

  useEffect(() => {
    const before = told.current;
    told.current = state;
    if (Object.entries(state).some(([key, value]) => before[key as keyof typeof state] !== value)) tell(state);
  });

  useEffect(() => {
    const hear = (event: MessageEvent) => {
      const news = (event.data as { workspace?: News & { frame?: string } } | null)?.workspace;
      if (event.origin !== window.location.origin || news?.frame !== id) return;
      // What the page said while the workspace was loading was said to nobody.
      if ("ready" in news) tell(latest.current);
      if ("camera" in news) setShot(news.camera);
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [id]);

  useLayoutEffect(() => {
    const holder = frame.current!.parentElement!;
    const measure = () => setSize(holder.clientWidth > 0 ? frameSize({ width: holder.clientWidth, height: holder.clientHeight }) : null);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(holder);
    return () => observer.disconnect();
  }, []);

  const camera = size && cameraTransform(size, whole ? null : shot);

  return (
    <iframe
      ref={frame}
      className="workspace-frame"
      src={address}
      title="Reviewonator on a sample pull request"
      tabIndex={-1}
      style={size && camera ? { width: size.width, height: size.height, transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})` } : undefined}
    />
  );
}
