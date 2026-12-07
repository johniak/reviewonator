export type FrameSize = { width: number; height: number; scale: number };
/** A part of the workspace, in pixels of the workspace's own layout. */
export type Shot = { left: number; top: number; width: number; height: number };

/** The width at which the workspace has room for all it shows: its three columns and a whole line of code. */
const desk = 1440;
/** A window narrower than this shows the workspace at its own size, in the layout it has for a narrow screen. */
const narrow = 720;
/** How much of the window a part of the workspace fills when the camera looks at it. */
const room = 0.9;

const clamp = (value: number, least: number, most: number) => Math.min(Math.max(value, least), most);

/**
 * The size the workspace is laid out at in a window of the page, and how much smaller it is then shown. A window
 * narrower than a desk shows the whole workspace, smaller, and the camera of a scene brings its parts closer.
 */
export function frameSize(window: { width: number; height: number }): FrameSize {
  const width = window.width >= narrow ? Math.max(window.width, desk) : window.width;
  const scale = window.width / width;
  return { width, height: Math.round(window.height / scale), scale };
}

/**
 * How the workspace is moved and scaled in its window so that the camera looks at `shot`: the part is in the
 * middle, as large as the window can show it whole, never larger than the workspace draws it, and no edge of
 * the workspace comes into the window. Without a shot the window shows all of the workspace.
 */
export function cameraTransform(size: FrameSize, shot: Shot | null): { x: number; y: number; scale: number } {
  if (!shot) return { x: 0, y: 0, scale: size.scale };
  const zoom = clamp(Math.min((size.width * room) / shot.width, (size.height * room) / shot.height), 1, 1 / size.scale);
  const scale = size.scale * zoom;
  const along = (window: number, layout: number, middle: number) => clamp(window / 2 - middle * scale, window - layout * scale, 0);
  // `|| 0` keeps a camera that does not move at 0, not at the -0 the arithmetic gives.
  return {
    x: along(size.width * size.scale, size.width, shot.left + shot.width / 2) || 0,
    y: along(size.height * size.scale, size.height, shot.top + shot.height / 2) || 0,
    scale,
  };
}

/** The smallest the window is shown under the first words, as a part of the size it stays at. */
const smallest = 0.6;
/** The least the page scrolls while the window goes to its side, so that it never jumps there. */
const leastWay = 320;

/**
 * Where the window stands while the first words of the page scroll away, as a move and a scale from where it
 * stays beside the chapters (`figure`, with its top left corner as the origin, and the height of the window
 * itself). With the page at its top the window is in the middle of the screen under the first words, at `top`,
 * and as large as the `room` there lets it be shown whole: the height the screen has for it. On a screen too
 * short for that it is cut by the edge of the screen. On its way it goes to the side and to its own size, so it
 * arrives where it stays all at once. `settled` says how far that is done, from 0 to 1.
 */
export function heroPose({ figure, screen, margin, top, room, scrolled }: {
  figure: { left: number; top: number; width: number; height: number };
  /** The width of the screen, and the margin the page keeps at each side of it. */
  screen: number;
  margin: number;
  top: number;
  room: number;
  scrolled: number;
}): { x: number; y: number; scale: number; settled: number } {
  const whole = figure.height > 0 ? (figure.width * room) / figure.height : Infinity;
  const width = Math.max(Math.min((screen - 2 * margin) * 0.86, desk, whole), figure.width * smallest);
  // The window rides up with the page. Where that way is short, or leads down, it takes the least way instead.
  const rise = top - figure.top;
  const progress = clamp(scrolled / Math.max(rise, leastWay), 0, 1);
  const settled = progress * progress * (3 - 2 * progress);
  return {
    x: ((screen - width) / 2 - figure.left) * (1 - settled) || 0,
    y: rise * (1 - progress) || 0,
    scale: 1 + (width / figure.width - 1) * (1 - settled),
    settled,
  };
}
