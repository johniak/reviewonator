import { useEffect, useState } from "react";
import type { Palette, ThemePreference } from "../src/domain/preferences";

export type { Palette, ThemePreference };
export type Appearance = { theme: ThemePreference; palette: Palette };

const key = "reviewonator-page";
const themes: ThemePreference[] = ["system", "light", "dark"];

/** The appearance a visitor chose on an earlier visit. The page has one address, so the browser can keep it. */
export function savedAppearance(): Appearance {
  let saved: Partial<Appearance> = {};
  try {
    saved = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    // A browser that keeps nothing still shows the page.
  }
  return {
    theme: themes.includes(saved.theme as ThemePreference) ? saved.theme as ThemePreference : "system",
    palette: saved.palette === "slate" ? "slate" : "copper",
  };
}

const prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

/** The page's theme and colours, applied to the document and remembered for the next visit. */
export function useAppearance() {
  const [appearance, setAppearance] = useState(savedAppearance);
  const [systemDark, setSystemDark] = useState(prefersDark);
  const dark = appearance.theme === "system" ? systemDark : appearance.theme === "dark";

  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.documentElement.dataset.palette = appearance.palette;
  }, [appearance.palette, dark]);

  const change = (next: Partial<Appearance>) => {
    const changed = { ...appearance, ...next };
    setAppearance(changed);
    try {
      localStorage.setItem(key, JSON.stringify(changed));
    } catch {
      // The choice then lasts for this visit only.
    }
  };

  return { ...appearance, dark, change };
}
