import { useEffect, useRef } from "react";

/**
 * Lets the parts of a section come into view one after another, once, when the section is scrolled to. The parts
 * are the elements marked `data-reveal` inside the returned element. The page hides them only when a script has
 * said it will show them (`has-reveal` on the document), so nothing stays hidden where this does not run.
 */
export function useReveal<T extends HTMLElement>() {
  const container = useRef<T>(null);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const parts = [...element.querySelectorAll<HTMLElement>("[data-reveal]")];
    const show = () => parts.forEach((part, index) => {
      part.style.setProperty("--reveal-order", String(index));
      part.dataset.reveal = "shown";
    });
    if (typeof IntersectionObserver !== "function") return show();
    document.documentElement.classList.add("has-reveal");
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      show();
      observer.disconnect();
    }, { rootMargin: "0px 0px -15% 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return container;
}
