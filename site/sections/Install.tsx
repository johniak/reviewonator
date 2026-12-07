import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { links } from "../content";

/** The ways to install, with the commands exactly as the README gives them. */
export const ways = [
  {
    id: "homebrew",
    label: "Homebrew",
    commands: [
      "brew trust johniak/tap",
      "brew install johniak/tap/reviewonator",
      '"$(brew --prefix)/bin/reviewonator" setup',
    ],
  },
  {
    id: "script",
    label: "Install script",
    commands: ['sh -c "$(curl -fsSL https://github.com/johniak/reviewonator/releases/latest/download/install.sh)"'],
  },
] as const;

export function Install() {
  const [wayId, setWayId] = useState<(typeof ways)[number]["id"]>("homebrew");
  const [copied, setCopied] = useState(false);
  const way = ways.find((candidate) => candidate.id === wayId)!;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(way.commands.join("\n"));
      setCopied(true);
    } catch {
      // Without access to the clipboard the commands can still be selected by hand.
    }
  };

  return (
    <section className="install" id="install" aria-labelledby="install-title">
      <div className="install-tile">
        <div className="install-mascot" aria-hidden="true" />
        <h2 id="install-title">Install Reviewonator</h2>
        <div className="install-ways" role="group" aria-label="How to install">
          {ways.map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={id === wayId} onClick={() => { setWayId(id); setCopied(false); }}>
              {label}
            </button>
          ))}
        </div>
        <div className="install-commands">
          <pre><code>{way.commands.join("\n")}</code></pre>
          <button type="button" className="install-copy" onClick={() => void copy()}>
            {copied ? <Check aria-hidden="true" size={16} /> : <Copy aria-hidden="true" size={16} />}
            <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>
        <p>
          For macOS and Linux. You need Claude Code or Codex, and the GitHub CLI signed in.{" "}
          <a href={links.requirements}>All requirements</a>
        </p>
      </div>
    </section>
  );
}
