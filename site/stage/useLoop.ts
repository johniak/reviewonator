import { useEffect, useState } from "react";

/**
 * What a scene does at this moment: wait for its turn, play, hold where the visitor paused it, or show its last
 * step and stay there, for a visitor who asked for less motion.
 */
export type Playback = "waiting" | "playing" | "paused" | "still";

/**
 * The step of a scene that plays in a loop. `durations` gives how long each step lasts; the last step is the
 * complete picture, which is what a scene that stands still shows.
 */
export function useLoop(durations: readonly number[], playback: Playback): number {
  const [step, setStep] = useState(0);
  const last = durations.length - 1;

  useEffect(() => {
    if (playback === "waiting") setStep(0);
    if (playback !== "playing") return;
    const timer = setTimeout(() => setStep((step + 1) % durations.length), durations[step]);
    return () => clearTimeout(timer);
  }, [durations, playback, step]);

  return playback === "still" ? last : step;
}
