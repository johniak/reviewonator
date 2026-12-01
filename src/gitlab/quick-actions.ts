// GitLab runs a line that starts with `/name` as a quick action, such as `/merge` or `/approve`, in every note it
// stores, also in a draft that gets published. The shape below is GitLab's own (lib/gitlab/quick_actions/extractor.rb):
// a slash at the very start of a line, a name, then a space or the end of the line.
const quickActionLine = /^\/[^\s/*][^\s/]*(?:\s|$)/;

type Fence = { indent: number; marker: string };

function openingFence(line: string): Fence | undefined {
  const match = line.match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
  // The info string of a backtick fence cannot hold a backtick; such a line is inline code.
  if (!match || (match[2].startsWith("`") && match[3].includes("`"))) return undefined;
  return { indent: match[1].length, marker: match[2] };
}

function closesFence(line: string, fence: Fence): boolean {
  const match = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
  return Boolean(match && match[1][0] === fence.marker[0] && match[1].length >= fence.marker.length);
}

/**
 * Makes sure GitLab reads review text as text and never as a command. After this, no line starts with `/name`:
 *
 * - Outside code, the slash gets a backslash, which Markdown does not show.
 * - A code block with such a line is indented by one space as a whole. Markdown removes that indentation again,
 *   so the code, also a suggestion, stays exactly as written.
 *
 * The result does not depend on GitLab reading the Markdown the way this function does.
 */
export function neutralizeQuickActions(text: string): string {
  // GitLab drops carriage returns before it looks for commands, so they cannot hide the start of a line.
  const lines = text.replaceAll("\r", "").split("\n");
  const escape = (line: string) => (quickActionLine.test(line) ? `\\${line}` : line);
  const output: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const fence = openingFence(lines[index]);
    if (!fence) {
      output.push(escape(lines[index]));
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < lines.length && !closesFence(lines[end], fence)) end += 1;
    const content = lines.slice(index + 1, end);
    if (!content.some((line) => quickActionLine.test(line))) {
      output.push(lines[index], ...content);
    } else if (fence.indent <= 2) {
      output.push(` ${lines[index]}`, ...content.map((line) => (line === "" ? line : ` ${line}`)));
    } else {
      // One more space would turn this fence into plain indented text, so its lines get the backslash instead.
      output.push(lines[index], ...content.map(escape));
    }
    if (end < lines.length) output.push(lines[end]);
    index = end + 1;
  }
  return output.join("\n");
}
