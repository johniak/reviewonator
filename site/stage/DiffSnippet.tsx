import { ChevronDown } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { DiffFile } from "../content";

const keywords = "async|await|catch|const|export|false|function|if|instanceof|return|throw|true|try|while";
const token = new RegExp(`(\\/\\/.*$)|("[^"]*"|'[^']*')|\\b(\\d+)\\b|\\b(${keywords})\\b|\\b([A-Za-z_]\\w*)(?=\\()`, "g");
const kinds = ["comment", "string", "number", "keyword", "function"] as const;

/** A line of code in the few colours a reader of a diff expects. */
function highlighted(code: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of code.matchAll(token)) {
    if (match.index > end) parts.push(code.slice(end, match.index));
    const kind = kinds[match.slice(1).findIndex((group) => group !== undefined)];
    parts.push(<span key={match.index} className={`syntax-${kind}`}>{match[0]}</span>);
    end = match.index + match[0].length;
  }
  if (end < code.length) parts.push(code.slice(end));
  return parts;
}

const marks = { add: "+", del: "−", context: "" } as const;

/**
 * A changed file as the workspace draws it: numbered rows, the added and the removed ones tinted, and whatever
 * belongs under a line right below it. `under` is keyed by the number of the line in the new file.
 */
export function DiffSnippet({ file, rows = [0, file.rows.length], under = {} }: {
  file: DiffFile;
  /** The first row to show and the one after the last. */
  rows?: [number, number];
  under?: Record<number, ReactNode>;
}) {
  return (
    <section className="snippet" aria-label={`Changes in ${file.path}`}>
      <div className="snippet-file"><ChevronDown aria-hidden="true" size={14} /> <code>{file.path}</code></div>
      <div className="snippet-rows">
        {file.rows.slice(...rows).map((row) => (
          <Fragment key={`${row.kind}-${row.oldLine}-${row.newLine}`}>
            <code className={`snippet-row snippet-${row.kind}`}>
              <span className="snippet-number">{row.newLine ?? row.oldLine}</span>
              <span className="snippet-mark" aria-hidden="true">{marks[row.kind]}</span>
              <span className="snippet-code">{highlighted(row.code)}</span>
            </code>
            {row.newLine !== undefined && under[row.newLine] && <div className="snippet-under">{under[row.newLine]}</div>}
          </Fragment>
        ))}
      </div>
    </section>
  );
}
