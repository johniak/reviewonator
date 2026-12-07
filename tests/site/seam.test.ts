// @vitest-environment node
import { describe, expect, it } from "vitest";
import { activeScene, seamInsets, visibleScenes } from "../../site/stage/seam";

// A window 500px tall whose top edge is 200px below the top of the viewport.
const window = { top: 200, height: 500 };

describe("the seam between two scenes of the pinned window", () => {
  it("never cuts the first scene, which lies under all the others", () => {
    expect(seamInsets(window, [-900, 2000])[0]).toBe(0);
  });

  it("hides a scene whose chapter has not reached the window yet", () => {
    expect(seamInsets(window, [0, 900])[1]).toBe(500);
  });

  it("cuts a scene at the line where its chapter begins, so the scene before it shows above that line", () => {
    // The chapter begins 320px below the top of the viewport, which is 120px into the window.
    expect(seamInsets(window, [-500, 320])[1]).toBe(120);
  });

  it("shows a scene in full once its chapter has passed the top of the window", () => {
    expect(seamInsets(window, [-1500, -80])[1]).toBe(0);
  });

  it("counts as visible only the scene that lies open and the ones that cut into it", () => {
    // Nothing has reached the window: the first scene alone.
    expect(visibleScenes(window, [0, 500, 500, 500])).toEqual([0]);
    // The second scene crosses the window: both can be seen.
    expect(visibleScenes(window, [0, 250, 500, 500])).toEqual([0, 1]);
    // The second scene covers the first, and the third cuts into the second.
    expect(visibleScenes(window, [0, 0, 100, 500])).toEqual([1, 2]);
    expect(visibleScenes(window, [0, 0, 0, 0])).toEqual([3]);
  });

  it("takes the last scene that covers more than half of the window as the one in front", () => {
    expect(activeScene(window, [0, 500, 500])).toBe(0);
    expect(activeScene(window, [0, 260, 500])).toBe(0);
    expect(activeScene(window, [0, 240, 500])).toBe(1);
    expect(activeScene(window, [0, 0, 100])).toBe(2);
  });
});
