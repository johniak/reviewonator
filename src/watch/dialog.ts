import type { CommandResult, CommandRunner } from "../platform/command";
import type { InboxItem } from "./inbox";

export type DialogChoice = { action: "open" | "review" | "later"; item?: InboxItem };

/** Every dynamic string is an argument of the script (`item N of argv`), never part of its text. */
function buttonScript(buttons: string[], defaultButton: string): string {
  const list = buttons.map((button) => `"${button}"`).join(", ");
  return `on run argv
  tell application "System Events"
    set answer to display dialog (item 2 of argv) with title (item 1 of argv) buttons {${list}} default button "${defaultButton}" with icon note giving up after 120
    return "button returned:" & (button returned of answer) & ", gave up:" & (gave up of answer)
  end tell
end run
`;
}

const LIST_SCRIPT = `on run argv
  tell application "System Events"
    set picked to choose from list (items 3 thru -1 of argv) with title (item 1 of argv) with prompt (item 2 of argv) without multiple selections allowed
    if picked is false then return "false"
    return item 1 of picked
  end tell
end run
`;

/** A little longer than `giving up after 120`; it also bounds the list picker, which has no timeout of its own. */
export const DIALOG_TIMEOUT_MS = 130_000;

/** Runs one osascript program; a failure, a kill, or an abort is `undefined`. */
async function osascript(runner: CommandRunner, script: string, args: string[]): Promise<CommandResult | undefined> {
  try {
    const result = await runner.run("osascript", ["-", ...args], script, { signal: AbortSignal.timeout(DIALOG_TIMEOUT_MS) });
    return result.exitCode === 0 ? result : undefined;
  } catch {
    return undefined;
  }
}

async function ask(runner: CommandRunner, script: string, args: string[]): Promise<string> {
  const result = await osascript(runner, script, args);
  if (!result) return "Later";
  if (/gave up:true/.test(result.stdout)) return "Later";
  return /button returned:([^,\n]*)/.exec(result.stdout)?.[1] ?? "Later";
}

const itemLine = (item: InboxItem) => `#${item.number} ${item.title} — ${item.author}`;

export async function showGroupDialog(runner: CommandRunner, title: string, items: InboxItem[]): Promise<DialogChoice> {
  if (items.length === 1) {
    const [item] = items;
    return choiceFor(await ask(runner, buttonScript(["Later", "Review", "Open"], "Open"), [title, itemLine(item)]), item);
  }
  const lines = items.map(itemLine);
  const first = await ask(runner, buttonScript(["Later", "Choose…"], "Choose…"), [title, lines.join("\n")]);
  if (first !== "Choose…") return { action: "later" };
  const listed = await osascript(runner, LIST_SCRIPT, [title, "Choose a pull request", ...lines]);
  const index = listed ? lines.indexOf(listed.stdout.replace(/\n$/, "")) : -1;
  if (index < 0) return { action: "later" };
  const item = items[index];
  return choiceFor(await ask(runner, buttonScript(["Cancel", "Review", "Open"], "Open"), [title, lines[index]]), item);
}

function choiceFor(button: string, item: InboxItem): DialogChoice {
  if (button === "Open") return { action: "open", item };
  if (button === "Review") return { action: "review", item };
  return { action: "later" };
}

export async function showReadyDialog(runner: CommandRunner, number: number): Promise<"open" | "later"> {
  const button = await ask(runner, buttonScript(["Later", "Open"], "Open"), ["Review ready", `The review of #${number} is ready.`]);
  return button === "Open" ? "open" : "later";
}

export async function showFailedDialog(runner: CommandRunner, number: number, prUrl: string): Promise<void> {
  const button = await ask(runner, buttonScript(["Later", "Review with /rr"], "Review with /rr"), [
    "Automatic review stopped",
    `The automatic review of #${number} needs you.`,
  ]);
  if (button === "Review with /rr") await runner.run("pbcopy", [], `/rr ${prUrl}`);
}
