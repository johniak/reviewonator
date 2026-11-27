// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CommandResult, CommandRunner } from "../../src/platform/command";
import type { InboxItem } from "../../src/watch/inbox";
import { DialogUnavailableError, showFailedDialog, showGroupDialog, showReadyDialog } from "../../src/watch/dialog";

type Call = { command: string; args: string[]; input?: string; signal?: AbortSignal };

function fakeRunner(results: (Partial<CommandResult> | "abort")[]): CommandRunner & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async run(command, args, input, options) {
      calls.push({ command, args, input, signal: options?.signal });
      const next = results[calls.length - 1];
      if (next === "abort") throw new DOMException("aborted", "AbortError");
      return { stdout: "", stderr: "", exitCode: 0, ...(next ?? {}) };
    },
  };
}

const item = (number: number, title: string, author = "ann"): InboxItem => ({
  number, title, url: `https://github.com/o/r/pull/${number}`, author,
  authorAssociation: "MEMBER", body: "", headSha: "abc",
});

const clicked = (button: string) => ({ stdout: `button returned:${button}, gave up:false\n` });

describe("showGroupDialog", () => {
  it("passes titles as arguments, never inside the script", async () => {
    const nasty = 'He said "hi" \\ end tell & do shell script "x" 🎉\nsecond line';
    const runner = fakeRunner([clicked("Open")]);
    await showGroupDialog(runner, 'Group "A"', [item(7, nasty)]);
    const [call] = runner.calls;
    expect(call.command).toBe("osascript");
    expect(call.args[0]).toBe("-");
    expect(call.args.join("\n")).toContain(nasty);
    expect(call.input).not.toContain(nasty);
    expect(call.input).not.toContain("hi");
    expect(call.input).not.toContain("Group");
    expect(call.input).toContain("giving up after 120");
    expect(call.input).toContain("System Events");
  });

  it.each([["Open", "open"], ["Review", "review"], ["Later", "later"]] as const)("maps the %s button", async (button, action) => {
    const pull = item(1, "t");
    const choice = await showGroupDialog(fakeRunner([clicked(button)]), "G", [pull]);
    expect(choice).toEqual(action === "later" ? { action } : { action, item: pull });
  });

  it("formats the item line and offers the three buttons", async () => {
    const runner = fakeRunner([clicked("Later")]);
    await showGroupDialog(runner, "G", [item(12, "Fix it", "bob")]);
    expect(runner.calls[0].args).toContain("#12 Fix it — bob");
    expect(runner.calls[0].input).toContain('{"Later", "Review", "Open"}');
  });

  it("returns later on a give-up, a Cancel button, or a killed osascript", async () => {
    expect(await showGroupDialog(fakeRunner([{ stdout: "button returned:, gave up:true\n" }]), "G", [item(1, "t")])).toEqual({ action: "later" });
    // A button named Cancel raises error -128 instead of returning.
    const cancelled = { exitCode: 1, stderr: "123:456: execution error: User canceled. (-128)\n" };
    expect(await showGroupDialog(fakeRunner([cancelled]), "G", [item(1, "t")])).toEqual({ action: "later" });
    // The timeout kills osascript, which then exits without a message.
    expect(await showGroupDialog(fakeRunner([{ exitCode: 143 }]), "G", [item(1, "t")])).toEqual({ action: "later" });
    // An unanswered list picker outlasts System Events' Apple event timeout, which is a give-up too.
    const timedOut = { exitCode: 1, stderr: "123:456: execution error: System Events got an error: AppleEvent timed out. (-1712)\n" };
    expect(await showGroupDialog(fakeRunner([clicked("Choose…"), timedOut]), "G", [item(1, "a"), item(2, "b")])).toEqual({ action: "later" });
  });

  it("says why osascript could not show a dialog, such as a missing automation permission", async () => {
    const denied = { exitCode: 1, stderr: "52:281: execution error: Not authorized to send Apple events to System Events. (-1743)\nsecond line\n" };
    const failure = showGroupDialog(fakeRunner([denied]), "G", [item(1, "t")]);
    await expect(failure).rejects.toBeInstanceOf(DialogUnavailableError);
    // The script offsets osascript puts first differ per script, so they are left out.
    await expect(failure).rejects.toThrow(/^execution error: Not authorized to send Apple events to System Events\. \(-1743\)$/);
    await expect(showReadyDialog(fakeRunner([denied]), "o/r", 5)).rejects.toBeInstanceOf(DialogUnavailableError);
    await expect(showGroupDialog(fakeRunner([clicked("Choose…"), denied]), "G", [item(1, "a"), item(2, "b")])).rejects.toBeInstanceOf(DialogUnavailableError);
  });

  it("chooses from a list, then asks what to do with the pick", async () => {
    const [a, b] = [item(1, "One"), item(2, 'Two "x"')];
    const runner = fakeRunner([clicked("Choose…"), { stdout: '#2 Two "x" — ann\n' }, clicked("Review")]);
    const choice = await showGroupDialog(runner, "G", [a, b]);
    expect(choice).toEqual({ action: "review", item: b });
    expect(runner.calls).toHaveLength(3);
    expect(runner.calls[0].input).toContain('{"Later", "Choose…"}');
    expect(runner.calls[1].input).toContain("choose from list");
    expect(runner.calls[1].args).toEqual(expect.arrayContaining(["#1 One — ann", '#2 Two "x" — ann']));
    expect(runner.calls[2].input).toContain('{"Cancel", "Review", "Open"}');
    expect(runner.calls[2].args).toContain('#2 Two "x" — ann');
  });

  it("treats a cancelled list and a cancelled action dialog as later", async () => {
    const items = [item(1, "a"), item(2, "b")];
    expect(await showGroupDialog(fakeRunner([clicked("Choose…"), { stdout: "false\n" }]), "G", items)).toEqual({ action: "later" });
    expect(await showGroupDialog(fakeRunner([clicked("Choose…"), { stdout: "#1 a — ann\n" }, clicked("Cancel")]), "G", items)).toEqual({ action: "later" });
    expect(await showGroupDialog(fakeRunner([clicked("Later")]), "G", items)).toEqual({ action: "later" });
  });
});

describe("timeouts", () => {
  it("passes an abort signal to every osascript call", async () => {
    const items = [item(1, "a"), item(2, "b")];
    const runner = fakeRunner([clicked("Choose…"), { stdout: "#1 a — ann\n" }, clicked("Open")]);
    await showGroupDialog(runner, "G", items);
    expect(runner.calls).toHaveLength(3);
    for (const call of runner.calls) expect(call.signal).toBeInstanceOf(AbortSignal);
  });

  it("treats an aborted picker or dialog as later", async () => {
    const items = [item(1, "a"), item(2, "b")];
    expect(await showGroupDialog(fakeRunner([clicked("Choose…"), "abort"]), "G", items)).toEqual({ action: "later" });
    expect(await showGroupDialog(fakeRunner(["abort"]), "G", [item(1, "a")])).toEqual({ action: "later" });
    expect(await showReadyDialog(fakeRunner(["abort"]), "o/r", 3)).toBe("later");
  });
});

describe("showReadyDialog", () => {
  it("names the repository and the pull request, and maps the buttons", async () => {
    const runner = fakeRunner([clicked("Open")]);
    expect(await showReadyDialog(runner, "o/r", 5)).toBe("open");
    expect(runner.calls[0].args).toEqual(["-", "Review ready", "The review of o/r #5 is ready."]);
    expect(runner.calls[0].input).toContain('{"Later", "Open"}');
    expect(runner.calls[0].input).not.toContain("o/r");
    expect(await showReadyDialog(fakeRunner([clicked("Later")]), "o/r", 5)).toBe("later");
    expect(await showReadyDialog(fakeRunner([{ exitCode: 143 }]), "o/r", 5)).toBe("later");
  });
});

describe("showFailedDialog", () => {
  it("copies /rr <url> through pbcopy", async () => {
    const runner = fakeRunner([clicked("Review with /rr")]);
    await showFailedDialog(runner, 9, "https://github.com/o/r/pull/9");
    expect(runner.calls[0].args).toEqual(["-", "Automatic review stopped", "The automatic review of #9 needs you."]);
    expect(runner.calls[0].input).toContain('{"Later", "Review with /rr"}');
    expect(runner.calls[1]).toEqual({ command: "pbcopy", args: [], input: "/rr https://github.com/o/r/pull/9" });
  });

  it("copies nothing on later", async () => {
    const runner = fakeRunner([clicked("Later")]);
    await showFailedDialog(runner, 9, "https://github.com/o/r/pull/9");
    expect(runner.calls).toHaveLength(1);
  });
});
