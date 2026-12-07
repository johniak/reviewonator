import { ArrowUpRight } from "lucide-react";
import markDark from "../web/brand/mark-dark.png";
import markLight from "../web/brand/mark-light.png";
import { useAppearance } from "./appearance";
import { links } from "./content";
import { Features } from "./sections/Features";
import { Footer } from "./sections/Footer";
import { FullSize } from "./sections/FullSize";
import { HowItWorks } from "./sections/HowItWorks";
import { Install } from "./sections/Install";
import { Stage, type Chapter } from "./stage/Stage";

const chapters: Chapter[] = [
  {
    id: "top",
    content: (
      <>
        <h1>AI review, human decision.</h1>
        <p className="lead">
          Reviewonator opens an AI review of your pull request as a workspace on your own machine. You read every
          finding beside the code, and nothing is published until you say so.
        </p>
        <div className="actions">
          <a className="button" href="#install">Install Reviewonator</a>
          <a className="text-link" href={links.repository}>View on GitHub <ArrowUpRight aria-hidden="true" size={16} /></a>
        </div>
        <p className="note">For Claude Code and Codex. GitHub pull requests and GitLab merge requests.</p>
      </>
    ),
  },
  {
    id: "briefing",
    content: (
      <>
        <h2>Know what the change is for</h2>
        <p>
          The review opens with a short note on what the pull request really does. The agent writes it from the
          ticket and the code, not from the author's description, and says where the two disagree.
        </p>
        <p>The note is private, and in the language you chose to read in.</p>
      </>
    ),
  },
  {
    id: "findings",
    content: (
      <>
        <h2>Each finding on its own line</h2>
        <p>
          Findings sit under the exact lines they are about, each with a severity you can see at a glance.
        </p>
        <p>
          The comment is written for the author, and it is all that can be published. The explanation under it
          is written for you, in your own language, and stays on your machine.
        </p>
      </>
    ),
  },
  {
    id: "discussion",
    content: (
      <>
        <h2>Ask before you decide</h2>
        <p>
          Not sure a finding is right? Ask the agent on the spot. It reads the code again and answers under the
          finding, and it rewrites the comment when you ask it to.
        </p>
        <p>The conversation is yours. None of it is published.</p>
      </>
    ),
  },
  {
    id: "decisions",
    content: (
      <>
        <h2>Include, reject, or rewrite</h2>
        <p>
          Every finding waits for your decision, and none is included until you include it. Keep the ones you stand
          behind, reject the rest, and edit the wording until it sounds like you.
        </p>
        <p className="invitation">This review is yours to decide. Include or reject the three findings in the window.</p>
      </>
    ),
  },
  {
    id: "publish",
    content: (
      <>
        <h2>Nothing goes out unconfirmed</h2>
        <p>
          The last step shows the exact review that will be posted: your decision and only the comments you included.
          The private notes stay behind.
        </p>
        <p>
          It is sent through your own GitHub or GitLab command line tool, as you, and only after you tick the box.
        </p>
      </>
    ),
  },
];

export function Page() {
  const appearance = useAppearance();

  return (
    <>
      <header className="site-nav">
        <a className="site-brand" href="#top">
          <img src={appearance.dark ? markDark : markLight} alt="" width={32} height={32} />
          Reviewonator
        </a>
        <nav aria-label="Sections of this page">
          <a href="#briefing">What it does</a>
          <a href="#how">How it works</a>
          <a href="#install">Install</a>
          <a href={links.repository}>GitHub</a>
        </nav>
      </header>
      <main>
        <Stage chapters={chapters} dark={appearance.dark} />
        <FullSize />
        <Features appearance={appearance} />
        <HowItWorks />
        <Install />
      </main>
      <Footer />
    </>
  );
}
