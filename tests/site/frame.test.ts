// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cameraTransform, frameSize, heroPose } from "../../site/stage/frame";

describe("the size of the workspace in a window of the page", () => {
  it("is laid out at the width of a desk, where the workspace has all its room, and shown smaller", () => {
    expect(frameSize({ width: 864, height: 600 })).toEqual({ width: 1440, height: 1000, scale: 0.6 });
  });

  it("is laid out at the window's own size when the window is wider than a desk", () => {
    expect(frameSize({ width: 1600, height: 800 })).toEqual({ width: 1600, height: 800, scale: 1 });
  });

  it("is the window's own size on a narrow screen, where the workspace has a layout of its own", () => {
    expect(frameSize({ width: 700, height: 600 })).toEqual({ width: 700, height: 600, scale: 1 });
    expect(frameSize({ width: 358, height: 560 })).toEqual({ width: 358, height: 560, scale: 1 });
  });
});

describe("the camera of a scene", () => {
  // A window of 864 by 600 pixels on a workspace of 1440 by 1000.
  const size = { width: 1440, height: 1000, scale: 0.6 };

  it("shows all of the workspace until a scene looks at a part of it", () => {
    expect(cameraTransform(size, null)).toEqual({ x: 0, y: 0, scale: 0.6 });
  });

  it("brings a part to the middle of the window, as large as the workspace draws it and no larger", () => {
    expect(cameraTransform(size, { left: 360, top: 300, width: 720, height: 400 })).toEqual({ x: -288, y: -200, scale: 1 });
  });

  it("shows a part that is larger than the window whole, with room around it", () => {
    const { scale } = cameraTransform(size, { left: 100, top: 100, width: 1200, height: 300 });
    expect(scale).toBeCloseTo(0.6 * (1440 * 0.9) / 1200);
  });

  it("never looks past an edge of the workspace", () => {
    expect(cameraTransform(size, { left: 0, top: 0, width: 720, height: 400 })).toEqual({ x: 0, y: 0, scale: 1 });
    expect(cameraTransform(size, { left: 720, top: 600, width: 720, height: 400 })).toEqual({ x: -576, y: -400, scale: 1 });
  });

  it("stays where it is on a narrow screen, where the workspace is shown at its own size", () => {
    expect(cameraTransform({ width: 358, height: 560, scale: 1 }, { left: 20, top: 900, width: 300, height: 200 })).toEqual({ x: 0, y: 0, scale: 1 });
  });
});

describe("the window under the first words of the page", () => {
  // The window stays 800 pixels wide at the right of a screen 1400 wide, 80 pixels from its top.
  const stage = { figure: { left: 540, top: 80, width: 800 }, screen: 1400, margin: 60, top: 420 };

  it("stands in the middle of the screen, larger, while the page is at its top", () => {
    const pose = heroPose({ ...stage, scrolled: 0 });
    // 86% of the room between the margins.
    expect(pose.scale).toBeCloseTo(1100.8 / 800);
    expect(540 + pose.x).toBeCloseTo((1400 - 1100.8) / 2);
    expect(pose).toMatchObject({ y: 340, settled: 0 });
  });

  it("rides up with the page, and goes to the side on that way", () => {
    const half = heroPose({ ...stage, scrolled: 170 });
    expect(half.y).toBe(170);
    expect(half.settled).toBeCloseTo(0.5);
    expect(half.x).toBeCloseTo(heroPose({ ...stage, scrolled: 0 }).x / 2);
  });

  it("arrives where it stays all at once: in its place, at its side, at its own size", () => {
    expect(heroPose({ ...stage, scrolled: 339 }).settled).toBeLessThan(1);
    expect(heroPose({ ...stage, scrolled: 340 })).toEqual({ x: 0, y: 0, scale: 1, settled: 1 });
    expect(heroPose({ ...stage, scrolled: 900 })).toEqual({ x: 0, y: 0, scale: 1, settled: 1 });
  });

  it("is never wider than a desk, and never smaller than where it stays", () => {
    const wide = heroPose({ figure: { left: 1500, top: 80, width: 1240 }, screen: 2800, margin: 60, top: 420, scrolled: 0 });
    expect(wide.scale).toBeCloseTo(1440 / 1240);
    const tight = heroPose({ figure: { left: 60, top: 80, width: 1000 }, screen: 1120, margin: 60, top: 420, scrolled: 0 });
    expect(tight.scale).toBe(1);
  });
});
