import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLoop, type Playback } from "../../site/stage/useLoop";

const durations = [1000, 2000, 3000];

function Scene({ playback }: { playback: Playback }) {
  return <p>step {useLoop(durations, playback)}</p>;
}

describe("a scene that plays in a loop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("goes through its steps, each for its own time, and starts again", () => {
    render(<Scene playback="playing" />);
    expect(screen.getByText("step 0")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText("step 1")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("step 2")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("step 0")).toBeInTheDocument();
  });

  it("holds its step while it is paused and goes on from there", () => {
    const { rerender } = render(<Scene playback="playing" />);
    act(() => vi.advanceTimersByTime(1000));
    rerender(<Scene playback="paused" />);
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("step 1")).toBeInTheDocument();
    rerender(<Scene playback="playing" />);
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText("step 2")).toBeInTheDocument();
  });

  it("goes back to its first step while it waits for its turn", () => {
    const { rerender } = render(<Scene playback="playing" />);
    act(() => vi.advanceTimersByTime(1000));
    rerender(<Scene playback="waiting" />);
    expect(screen.getByText("step 0")).toBeInTheDocument();
  });

  it("shows its last step and never moves for a visitor who asked for less motion", () => {
    render(<Scene playback="still" />);
    expect(screen.getByText("step 2")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("step 2")).toBeInTheDocument();
  });
});
