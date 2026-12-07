/** A box by its top edge and its height, in pixels of the viewport. */
export type Box = { top: number; height: number };

/**
 * How far from its top edge each scene of the pinned window is cut off. A scene is cut at the line where its
 * chapter begins, so the scene before it shows above that line and the page and the window change together.
 * The first scene lies under all the others and is never cut.
 */
export function seamInsets(window: Box, chapterTops: number[]): number[] {
  return chapterTops.map((top, index) => (index === 0 ? 0 : Math.min(Math.max(top - window.top, 0), window.height)));
}

/** The scene in front: the last one that covers more than half of the window. */
export function activeScene(window: Box, insets: number[]): number {
  let active = 0;
  insets.forEach((inset, index) => {
    if (inset < window.height / 2) active = index;
  });
  return active;
}

/**
 * The scenes that can be seen: the last one that lies open in full, and each later one that has begun to cut
 * into the window. Everything before the open one is covered by it.
 */
export function visibleScenes(window: Box, insets: number[]): number[] {
  const open = insets.lastIndexOf(0);
  return insets.flatMap((inset, index) => (index === open || (index > open && inset < window.height) ? [index] : []));
}
