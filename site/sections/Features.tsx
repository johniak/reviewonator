import { ExternalLink, FileText, GitPullRequest } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ReviewingStatus } from "../../web/components/ReviewingStatus";
import type { Palette, ThemePreference, useAppearance } from "../appearance";
import { links, pullRequest } from "../content";
import { useReveal } from "../useReveal";

const themes: Array<{ value: ThemePreference; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const palettes: Array<{ value: Palette; label: string }> = [
  { value: "copper", label: "Paper Copper" },
  { value: "slate", label: "Slate" },
];

function Tile({ title, wide = false, proof, children }: { title: string; wide?: boolean; proof: ReactNode; children: ReactNode }) {
  return (
    <article className={wide ? "tile tile-wide" : "tile"} data-reveal>
      <div className="tile-proof" data-ui>{proof}</div>
      <div className="tile-copy">
        <h3>{title}</h3>
        {children}
      </div>
    </article>
  );
}

/** A piece of the workspace shown as a picture: it is real, but there is nothing behind it to press. */
function Picture({ children }: { children: ReactNode }) {
  return <div aria-hidden="true" inert>{children}</div>;
}

/** The status of a review that has just started. Its clock starts when the visitor gets to it. */
function Reviewing() {
  const picture = useRef<HTMLDivElement>(null);
  const [startedAt, setStartedAt] = useState(() => new Date().toISOString());

  useEffect(() => {
    if (!picture.current || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setStartedAt(new Date().toISOString());
    });
    observer.observe(picture.current);
    return () => observer.disconnect();
  }, []);

  return <div ref={picture}><Picture><ReviewingStatus startedAt={startedAt} /></Picture></div>;
}

export function Features({ appearance }: { appearance: ReturnType<typeof useAppearance> }) {
  const section = useReveal<HTMLElement>();

  return (
    <section className="features" aria-labelledby="features-title" ref={section}>
      <div className="features-head">
        <h2 id="features-title" data-reveal>Fits the way you already work</h2>
        <p data-reveal>
          Reviewonator adds one step to a review, the one where you decide. Everything around it stays as it is.
        </p>
      </div>
      <div className="features-grid">
        <Tile
          title="GitHub and GitLab"
          proof={(
            <Picture>
              <div className="proof-hosts">
                <div className="pr-heading"><span>#{pullRequest.number}</span><a><GitPullRequest size={16} /> View PR on GitHub <ExternalLink size={13} /></a></div>
                <div className="pr-heading"><span>!7</span><a><GitPullRequest size={16} /> View MR on GitLab <ExternalLink size={13} /></a></div>
              </div>
            </Picture>
          )}
        >
          <p>
            A pull request and a merge request are reviewed the same way. Reviewonator reads and publishes
            through <code>gh</code> and <code>glab</code>, with the access you already have.
          </p>
        </Tile>
        <Tile
          wide
          title="Claude Code and Codex"
          proof={(
            <dl className="terminal">
              <dt>Claude Code</dt>
              <dd><code>/reviewonator https://github.com/acme/widgets/pull/42</code></dd>
              <dt>Codex</dt>
              <dd><code>$reviewonator https://gitlab.com/acme/widgets/-/merge_requests/7</code></dd>
            </dl>
          )}
        >
          <p>One skill serves both agents, and <code>rr</code> is its short name. The agent you already use writes the review.</p>
        </Tile>
        <Tile
          wide
          title="Your project's rules"
          proof={(
            <div className="terminal">
              <p className="terminal-file"><FileText aria-hidden="true" size={14} /> <code>.claude/skills/review/SKILL.md</code></p>
              <pre><code>{"- Every behavior change is covered by tests.\n- Use only functional pytest tests; do not mock the database."}</code></pre>
            </div>
          )}
        >
          <p>
            The agent reads the instruction files of your repository and a <a href={links.rules}>review skill</a> you
            can add to it. A broken rule comes back as a finding.
          </p>
        </Tile>
        <Tile
          title="It stays on your machine"
          proof={<div className="terminal"><pre><code>Reviewonator is ready at http://127.0.0.1:49971/</code></pre></div>}
        >
          <p>
            The workspace is served on a loopback address for one review. Your credentials stay in the command line
            tool and never reach the page.
          </p>
        </Tile>
        <Tile
          title="Your theme"
          proof={(
            <div className="proof-appearance">
              <div className="theme-switcher" role="group" aria-label="Colour scheme of this page">
                {themes.map(({ value, label }) => (
                  <button key={value} type="button" className={appearance.theme === value ? "active" : ""} aria-pressed={appearance.theme === value} onClick={() => appearance.change({ theme: value })}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="theme-switcher" role="group" aria-label="Colour theme of this page">
                {palettes.map(({ value, label }) => (
                  <button key={value} type="button" className={appearance.palette === value ? "active" : ""} aria-pressed={appearance.palette === value} onClick={() => appearance.change({ palette: value })}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
        >
          <p>Two colour themes, each light and dark. This page wears the same ones, so try them here.</p>
        </Tile>
        <Tile wide title="Start reading at once" proof={<Reviewing />}>
          <p>
            In early mode the diff opens right away. The note about the change and the findings arrive while you
            read, and you can already write comments of your own.
          </p>
        </Tile>
      </div>
    </section>
  );
}
