import { useEffect, useState } from "react";

const matches = (query: string) => typeof matchMedia === "function" && matchMedia(query).matches;

/** True while the visitor's screen or system matches a media query. */
export function useMediaQuery(query: string): boolean {
  const [matching, setMatching] = useState(() => matches(query));

  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia(query);
    const update = () => setMatching(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);

  return matching;
}
