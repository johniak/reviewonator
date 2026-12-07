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
    scene: "hero",
    picture: "Reviewonator with a pull request open: a finding under the line it is about, and the reviewer's private discussion about it with the AI agent.",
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
    more: {
      id: "findings",
      content: (
        <>
          <h2>Each finding on its own line</h2>
          <p>
            A finding sits under the exact line it is about. The comment is written for the author, and it is all
            that can be published.
          </p>
          <p>
            The explanation under it is written for you, in your own language. Your discussion with the agent
            stays there too, and both stay on your machine.
          </p>
        </>
      ),
    },
  },
  {
    id: "start",
    scene: "start",
    picture: "A terminal: the reviewer types /rr and the number of a pull request, and Reviewonator opens while the AI agent is still reviewing.",
    content: (
      <>
        <h2>It starts in your terminal</h2>
        <p>
          Type <code>/rr</code> and the number of the pull request, or its address, in Claude Code or Codex.
          Reviewonator opens in your browser, on your own machine. In the early mode it opens at once, while the
          agent is still reading the code.
        </p>
        <p>It works through the GitHub or GitLab command line tool you already use, with the login you already have.</p>
      </>
    ),
  },
  {
    id: "briefing",
    scene: "briefing",
    picture: "Reviewonator: the agent's private note about the pull request arrives, in Polish, under three short headings.",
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
    id: "discussion",
    scene: "discussion",
    picture: "Reviewonator: the reviewer asks the AI agent about a finding. The agent answers under it and rewrites its comment with a suggested change.",
    content: (
      <>
        <h2>Ask before you decide</h2>
        <p>
          Not sure a finding is right? Ask the agent on the spot. It reads the code again and answers under the
          finding, and it rewrites its comment when the answer changes it.
        </p>
        <p>The conversation is yours. None of it is published.</p>
      </>
    ),
  },
  {
    id: "comment",
    scene: "comment",
    picture: "Reviewonator: the reviewer presses the plus beside a line of the diff and writes a comment of their own.",
    content: (
      <>
        <h2>Add what the AI missed</h2>
        <p>
          You read the code too. Press the plus beside any line and write your own comment. Add it to the review as
          you wrote it, or send it to the agent first, to check it against the code.
        </p>
        <p>Your comments go out with the review like any other, once you include them.</p>
      </>
    ),
  },
  {
    id: "decisions",
    scene: "decisions",
    picture: "Reviewonator: the reviewer includes a finding, adds a sentence to another and includes it, rejects a third, and includes their own comment.",
    content: (
      <>
        <h2>Include, reject, or rewrite</h2>
        <p>
          Every comment waits for your decision, and none is included until you include it. Keep the ones you stand
          behind, reject the rest, and edit the wording until it sounds like you.
        </p>
      </>
    ),
  },
  {
    id: "publish",
    scene: "publish",
    picture: "Reviewonator: the reviewer opens the last step, reads the comments that go out, writes a summary, chooses to request changes, ticks the confirmation, and publishes.",
    content: (
      <>
        <h2>Nothing goes out unconfirmed</h2>
        <p>
          The last step shows the exact review that will be posted: your verdict, your summary, and only the
          comments you included. The private notes stay behind.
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
          <a href="#start">What it does</a>
          <a href="#how">How it works</a>
          <a href="#install">Install</a>
          <a href={links.repository}>GitHub</a>
        </nav>
      </header>
      <main>
        <Stage chapters={chapters} appearance={appearance} />
        <FullSize />
        <Features appearance={appearance} />
        <HowItWorks />
        <Install />
      </main>
      <Footer />
    </>
  );
}
