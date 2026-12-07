import "../../web/styles.css";
import "./film.css";
import { playbacks, sceneNames, type Playback, type SceneName } from "./scenes";
import { openWorkspace, type Appearance } from "./workspace";

/**
 * The document inside a window of the page: Reviewonator itself, on the sample pull request, played as a film.
 * The page around it says which scene to open and how it looks, first in the address and then in messages.
 */
const asked = new URLSearchParams(window.location.search);
const page = window.parent === window ? null : window.parent;

const sceneOf = (value: unknown): SceneName => (sceneNames.includes(value as SceneName) ? value as SceneName : "hero");
const playbackOf = (value: unknown): Playback | undefined => (playbacks.includes(value as Playback) ? value as Playback : undefined);
const appearanceOf = (theme: unknown, palette: unknown): Appearance | undefined =>
  theme === "system" || theme === "light" || theme === "dark" ? { theme, palette: palette === "slate" ? "slate" : "copper" } : undefined;

const workspace = openWorkspace(document.getElementById("root")!, {
  scene: sceneOf(asked.get("scene")),
  playback: playbackOf(asked.get("playback")),
  appearance: appearanceOf(asked.get("theme"), asked.get("palette")),
  // The page has several windows. Each says which one it is, by the name the page gave it.
  report: (news) => page?.postMessage({ workspace: { ...news, frame: asked.get("frame") } }, window.location.origin),
});

window.addEventListener("message", (event) => {
  if (event.source !== page || event.origin !== window.location.origin) return;
  const told = (event.data as { workspace?: Record<string, unknown> } | null)?.workspace;
  if (!told) return;
  const playback = playbackOf(told.playback);
  const appearance = appearanceOf(told.theme, told.palette);
  if (playback) workspace.play(playback);
  if (appearance) workspace.appear(appearance);
});
