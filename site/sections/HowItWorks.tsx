import { useEffect, useRef } from "react";
import type { SessionResult } from "../../src/server/session";
import { useReveal } from "../useReveal";

/** What the command line prints for the agent once the review is out, in the shape the application gives it. */
export const published: SessionResult = {
  status: "published",
  review: { id: 99, url: "https://github.com/acme/widgets/pull/42#pullrequestreview-99", state: "CHANGES_REQUESTED" },
};

const steps: Array<{ title: string; text: string; code?: string }> = [
  {
    title: "You give your agent a link",
    text: "In Claude Code or Codex, run the skill with the address of a pull request or a merge request.",
    code: "/reviewonator https://github.com/acme/widgets/pull/42",
  },
  {
    title: "The agent reads the change",
    text: "It reads the diff, the discussion, the checks and the linked ticket, follows the review rules of your repository, and writes its findings.",
  },
  {
    title: "The workspace opens in your browser",
    text: "It is served from your own machine, for this one review.",
    code: "Reviewonator is ready at http://127.0.0.1:49971/",
  },
  {
    title: "You read, ask and decide",
    text: "Your questions go to the agent, and its answers come back into the same window.",
  },
  {
    title: "You confirm, and it is published as you",
    text: "Reviewonator posts the review through gh or glab and hands the agent one line with the result.",
    code: JSON.stringify(published),
  },
];

/**
 * The way of one review from the terminal to the pull request, as a line that fills while the visitor reads down
 * it. Without a script the line is simply full.
 */
export function HowItWorks() {
  const head = useReveal<HTMLDivElement>();
  const list = useRef<HTMLOListElement>(null);
  const fill = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let frame = 0;
    const draw = () => {
      frame = 0;
      if (!list.current || !fill.current) return;
      const box = list.current.getBoundingClientRect();
      // The line has reached whatever is above the middle of the screen.
      const reached = Math.min(Math.max((window.innerHeight * 0.55 - box.top) / box.height, 0), 1);
      fill.current.style.transform = `scaleY(${reached})`;
      for (const step of list.current.children) {
        const top = step.getBoundingClientRect().top - box.top;
        step.toggleAttribute("data-reached", top <= reached * box.height);
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section className="how" id="how" aria-labelledby="how-title">
      <div className="how-head" ref={head}>
        <h2 id="how-title" data-reveal>One command starts it</h2>
        <p data-reveal>
          You stay in your terminal until there is something to decide. Then the review comes to you, and it
          leaves only when you send it.
        </p>
      </div>
      <div className="how-path">
        <div className="how-line" aria-hidden="true"><div className="how-line-fill" ref={fill} /></div>
        <ol ref={list}>
          {steps.map((step) => (
            <li key={step.title} data-reached>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
              {step.code && <pre><code>{step.code}</code></pre>}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
