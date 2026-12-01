import { parsePatchFiles } from "@pierre/diffs";

export type PatchFile = {
  path: string;
  /** The path before the change, when the file was renamed. */
  previousPath?: string;
  additions: number;
  deletions: number;
};

const pathHeader = /^(?:diff --git |--- |\+\+\+ |rename (?:from|to) |copy (?:from|to) |Binary files )/;
const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
const quotedPath = /"((?:[^"\\]|\\.)*)"/g;
const escapedBytes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** The path git wrote as a quoted string, or that string itself when git would quote it in every case. */
function unquotePath(quoted: string, body: string): string {
  const bytes: number[] = [];
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] !== "\\") {
      bytes.push(...new TextEncoder().encode(body[index]));
    } else if (/^[0-3][0-7]{2}$/.test(body.slice(index + 1, index + 4))) {
      bytes.push(Number.parseInt(body.slice(index + 1, index + 4), 8));
      index += 3;
    } else if (escapedBytes[body[index + 1]] !== undefined) {
      bytes.push(escapedBytes[body[index + 1]]);
      index += 1;
    } else {
      return quoted;
    }
  }
  // A control character, a quote, or a backslash needs the quotes also for git itself.
  if (bytes.some((byte) => byte < 0x20 || byte === 0x7f || byte === 0x22 || byte === 0x5c)) return quoted;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return quoted;
  }
}

/**
 * Writes the file names of a patch the way people write them. git prints a name with a character outside ASCII
 * as a quoted string of bytes, `"caf\303\251.txt"`, and a host hands that patch on as it is. Every reader of the
 * patch would take those quotes and backslashes for the name. This is what git prints with `core.quotePath` off.
 * Only the headers change: the lines of a hunk are counted and left alone.
 */
export function unquotePatchPaths(patch: string): string {
  if (!patch.includes('"')) return patch;
  let oldLines = 0;
  let newLines = 0;
  return patch.split("\n").map((line) => {
    if (oldLines > 0 || newLines > 0) {
      if (line.startsWith("\\")) return line;
      if (!line.startsWith("+")) oldLines -= 1;
      if (!line.startsWith("-")) newLines -= 1;
      return line;
    }
    const hunk = line.match(hunkHeader);
    if (hunk) {
      oldLines = Number(hunk[1] ?? 1);
      newLines = Number(hunk[2] ?? 1);
      return line;
    }
    return pathHeader.test(line) ? line.replace(quotedPath, unquotePath) : line;
  }).join("\n");
}

/** The files of a git patch with their line counts, for a host that does not report them itself. */
export function summarizePatch(patch: string): PatchFile[] {
  return parsePatchFiles(patch, "reviewonator-summary", true).flatMap((parsed) => parsed.files).map((file) => {
    const changes = file.hunks.flatMap((hunk) => hunk.hunkContent).filter((content) => content.type !== "context");
    return {
      path: file.name,
      ...(file.prevName && file.prevName !== file.name ? { previousPath: file.prevName } : {}),
      additions: changes.reduce((sum, change) => sum + change.additions, 0),
      deletions: changes.reduce((sum, change) => sum + change.deletions, 0),
    };
  });
}

/** Where a line of the diff sits on each side: an added line has no old number, a removed line no new one. */
export type DiffLinePosition = {
  path: string;
  previousPath: string;
  oldLine?: number;
  newLine?: number;
};

/**
 * Finds a line of the diff by the side it is shown on. An unchanged line gets both numbers,
 * because some hosts need both to place a comment on it.
 */
export function locateDiffLine(
  patch: string,
  location: { path: string; side: "LEFT" | "RIGHT"; line: number },
): DiffLinePosition | undefined {
  const file = parsePatchFiles(patch, "reviewonator-position", true)
    .flatMap((parsed) => parsed.files)
    .find((candidate) => candidate.name === location.path);
  if (!file) return undefined;
  const found = (oldLine?: number, newLine?: number): DiffLinePosition => ({
    path: file.name,
    previousPath: file.prevName ?? file.name,
    ...(oldLine !== undefined ? { oldLine } : {}),
    ...(newLine !== undefined ? { newLine } : {}),
  });
  for (const hunk of file.hunks) {
    let oldLine = hunk.deletionStart;
    let newLine = hunk.additionStart;
    for (const content of hunk.hunkContent) {
      if (content.type === "context") {
        const offset = location.line - (location.side === "LEFT" ? oldLine : newLine);
        if (offset >= 0 && offset < content.lines) return found(oldLine + offset, newLine + offset);
        oldLine += content.lines;
        newLine += content.lines;
        continue;
      }
      if (location.side === "LEFT" && location.line >= oldLine && location.line < oldLine + content.deletions) {
        return found(location.line, undefined);
      }
      if (location.side === "RIGHT" && location.line >= newLine && location.line < newLine + content.additions) {
        return found(undefined, location.line);
      }
      oldLine += content.deletions;
      newLine += content.additions;
    }
  }
  return undefined;
}
