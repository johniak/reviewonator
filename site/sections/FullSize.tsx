import { useState } from "react";
// The screenshots of the README: the real workspace on a wide screen, with the same pull request as the window above.
import review from "../../docs/assets/reviewonator-diff.png";
import discussion from "../../docs/assets/live-finding-discussion.png";
import existing from "../../docs/assets/pr-discussion.png";
import publish from "../../docs/assets/reviewonator-overview.png";
import { useReveal } from "../useReveal";

export const shots = [
  {
    name: "The review",
    picture: review,
    alt: "The Reviewonator workspace: the list of findings on the left, the diff with a finding under line 8 in the middle, the review summary on the right.",
    caption: "The diff with the agent's findings in place, and a question of your own on line 8.",
  },
  {
    name: "A discussion",
    picture: discussion,
    alt: "A finding in the diff with its private discussion: the reviewer's question and the agent's answer under the comment.",
    caption: "A finding with its private discussion: your question, and the agent's answer.",
  },
  {
    name: "What others said",
    picture: existing,
    alt: "The workspace with the panel on the right showing the comments and reviews already published on the pull request.",
    caption: "The comments and reviews already on the pull request, one tab away from the diff.",
  },
  {
    name: "The last step",
    picture: publish,
    alt: "The publish dialog over the workspace: the review decision, the two included comments, and the ticked confirmation.",
    caption: "Two findings included, the publish dialog open, and the confirmation ticked.",
  },
] as const;

/** The workspace at its real size, in the screenshots the project keeps up to date with the application. */
export function FullSize() {
  const [chosen, setChosen] = useState(0);
  const section = useReveal<HTMLElement>();

  return (
    <section className="full-size" aria-labelledby="full-size-title" ref={section}>
      <div className="full-size-head">
        <h2 id="full-size-title" data-reveal>The whole workspace</h2>
        <p data-reveal>
          The window above is cut down to fit beside the text. On your screen the review has room: every changed
          file, your own questions on any line, and what others already said about the pull request.
        </p>
      </div>
      <div className="shot-choice" role="group" aria-label="Screenshots of the workspace" data-reveal>
        {shots.map(({ name, caption }, index) => (
          <button key={name} type="button" aria-pressed={index === chosen} onClick={() => setChosen(index)}>
            <strong>{name}</strong>
            <span>{caption}</span>
          </button>
        ))}
      </div>
      {/* All four lie on each other, so one fades into the next and the page keeps its height. */}
      <a className="shot" href={shots[chosen].picture} aria-label={`${shots[chosen].name}: open the screenshot at full size`} data-reveal>
        {shots.map(({ picture, alt }, index) => (
          <img
            key={picture}
            src={picture}
            alt={index === chosen ? alt : ""}
            aria-hidden={index !== chosen}
            data-chosen={index === chosen ? "" : undefined}
            width={1920}
            height={1080}
            loading="lazy"
          />
        ))}
      </a>
    </section>
  );
}
