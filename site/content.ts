import sample from "../docs/assets/screenshots.review.json";
// The page shows the same pull request and the same review as the screenshots of the README.
import patch from "../tests/e2e/fixtures/pr.patch?raw";
import type { Briefing } from "../src/domain/review";
import type { ReviewComment } from "../web/types";

const repository = "https://github.com/johniak/reviewonator";

export const links = {
  repository,
  features: `${repository}/blob/main/docs/features.md`,
  changelog: `${repository}/blob/main/CHANGELOG.md`,
  license: `${repository}/blob/main/LICENSE`,
  requirements: `${repository}#requirements`,
  rules: `${repository}#project-review-rules`,
};

export const pullRequest = {
  number: 42,
  title: "Make payment retries resilient",
  author: "octocat",
  additions: 8,
  deletions: 1,
};

/** The language of the reviewer's private notes in the sample. Everything public is in English. */
export const reviewerLanguage: string = sample.languages.reviewerNotes;

// The sample names its ticket with an address in someone else's repository. A public page does not link there.
const { url: _ticketUrl, ...ticket } = sample.briefing.ticket;
export const briefing: Briefing = { ticket, text: sample.briefing.text };

const everyFinding = sample.comments as unknown as ReviewComment[];

/** The findings as the agent delivers them: nothing discussed yet. */
export const findings: ReviewComment[] = everyFinding.map(({ discussion: _discussion, ...finding }) => finding);

/** The private discussion of the first finding, a question and the agent's answer. */
export const discussion = everyFinding[0].discussion ?? [];

export type DiffRow = { kind: "context" | "add" | "del"; oldLine?: number; newLine?: number; code: string };
export type DiffFile = { path: string; rows: DiffRow[] };

/** The files of a patch with their numbered rows. */
export function readPatch(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ b/")) files.push({ path: line.slice(6), rows: [] });
    else if (line.startsWith("@@")) {
      const [, from, to] = /-(\d+)(?:,\d+)? \+(\d+)/.exec(line)!;
      oldLine = Number(from);
      newLine = Number(to);
    } else if (files.length === 0 || /^(diff |index |--- |\\)/.test(line) || line === "") continue;
    else if (line.startsWith("+")) files.at(-1)!.rows.push({ kind: "add", newLine: newLine++, code: line.slice(1) });
    else if (line.startsWith("-")) files.at(-1)!.rows.push({ kind: "del", oldLine: oldLine++, code: line.slice(1) });
    else files.at(-1)!.rows.push({ kind: "context", oldLine: oldLine++, newLine: newLine++, code: line.slice(1) });
  }
  return files;
}

export const files = readPatch(patch);

/** The rows of a file that end at a line of the new file: that line and the few before it. */
export function rowsEndingAt(file: DiffFile, line: number, count: number): [number, number] {
  const index = file.rows.findIndex((row) => row.newLine === line);
  return [Math.max(index - count + 1, 0), index + 1];
}
