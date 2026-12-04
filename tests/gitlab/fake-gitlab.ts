import { summarizePatch, unquotePatchPaths } from "../../src/domain/patch";
import type { CommandResult, CommandRunner, RunOptions } from "../../src/platform/command";

export const mrUrl = "https://gitlab.com/acme/platform/widgets/-/merge_requests/42";

export const diffRefs = { base_sha: "merge-base-sha", start_sha: "target-sha", head_sha: "head-sha" };

export const patch = `diff --git a/src/old-name.ts b/src/example.ts
similarity index 80%
rename from src/old-name.ts
rename to src/example.ts
index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222 100644
--- a/src/old-name.ts
+++ b/src/example.ts
@@ -1,4 +1,5 @@
 export function answer() {
-  return 41;
+  const answer = 42;
+  return answer;
 }
 // end
diff --git a/docs/notes.md b/docs/notes.md
new file mode 100644
index 0000000000000000000000000000000000000000..3333333333333333333333333333333333333333
--- /dev/null
+++ b/docs/notes.md
@@ -0,0 +1 @@
+The answer is 42.
`;

const ok = (stdout = ""): CommandResult => ({ stdout, stderr: "", exitCode: 0 });

const failure = (status: number, message: string): CommandResult => ({
  stdout: JSON.stringify({ message }),
  stderr: `glab: ${message} (HTTP ${status})`,
  exitCode: 1,
});

const lines = (items: unknown[]) => ok(items.map((item) => JSON.stringify(item)).join("\n"));

/** What `glab api` prints when gitlab.com refuses a request for its limit of requests, as seen on 2026-12-04. */
const overLimit: CommandResult = {
  stdout: "Rate limit exceeded; see https://docs.gitlab.com/user/gitlab_com/rate_limits/ for more details",
  stderr: "glab: HTTP 429",
  exitCode: 1,
};

type Draft = { id: number; note: string; position?: unknown; line_code?: string | null };
type Note = { id: number; body: string; system: boolean; author: { username: string } };

/**
 * A small GitLab behind the `glab` command: it keeps drafts, published comments, and the review state in memory,
 * so a test can read what a review really left behind instead of what was sent.
 */
export class FakeGitLab implements CommandRunner {
  readonly calls: Array<{ command: string; args: string[]; input?: string; options?: RunOptions }> = [];
  installed = true;
  authenticated = true;
  version = "19.7.0-pre";
  username = "reviewer";
  mergeRequest: Record<string, unknown> = {
    id: 9001,
    iid: 42,
    title: "Return the correct answer",
    description: "Make the answer reusable.",
    state: "opened",
    draft: false,
    labels: ["bug", "backend"],
    author: { username: "octocat", name: "The Octocat", avatar_url: "https://gitlab.com/octocat.png" },
    source_branch: "fix-answer",
    target_branch: "main",
    sha: "head-sha",
    diff_refs: diffRefs,
    // GitLab's own address of the merge request. The client must not depend on it.
    web_url: "https://gitlab.example.net/renamed/widgets/-/merge_requests/42",
    head_pipeline: { id: 5, project_id: 99 },
  };
  commits: unknown[] = [
    { id: "head-sha", title: "Explain the answer", committed_date: "2026-07-14T12:15:00Z", author_name: "Someone Else" },
    { id: "first-sha", title: "Return the correct answer", committed_date: "2026-07-14T12:00:00Z", author_name: "The Octocat" },
  ];
  patch = patch;
  discussions: unknown[] = [];
  closedIssues: unknown[] = [];
  jobs: unknown[] = [];
  bridges: unknown[] = [];
  issue: Record<string, unknown> | undefined;
  issueNotes: unknown[] = [];
  /** File contents by `path@ref`, and blobs by their object id. */
  files: Record<string, string> = {};
  blobs: Record<string, string> = {};
  approvals = { user_can_approve: true, user_has_approved: false };

  drafts: Draft[] = [];
  published: Draft[] = [];
  /**
   * Comments and system notes on the merge request, by their time, oldest first. One was there before the review.
   * The ids need not follow the time: GitLab dates a summary back to the start of its review.
   */
  notes: Note[] = [{ id: 40, body: "An earlier comment.", system: false, author: { username: "reviewer" } }];
  /** Summary notes this review posted, oldest first. */
  summaries: string[] = [];
  bulkPublishRequests: unknown[] = [];
  approvedWith: unknown[] = [];
  /** The review state GitLab recorded for the user, as the reviewers list shows it. */
  reviewerState: string | undefined;

  /** What goes wrong, when a test wants something to. */
  rejectDraft: (draft: { note: string }) => string | undefined = () => undefined;
  refuseDeletingDrafts = false;
  /**
   * Whether GitLab finds the position of a draft in the diff. It saves the draft either way and says "no" only by
   * an empty `line_code`. GitLab knows the files by their real names, however the patch spells them.
   */
  placesDraft: (position: { new_path?: string }) => boolean = (position) =>
    summarizePatch(unquotePatchPaths(this.patch)).some((file) => file.path === position.new_path);
  /**
   * `before`: no comment is published. `afterComments`: the comments are public and still listed as drafts, because
   * GitLab removes the drafts only after it has created every comment. `afterDrafts`: the comments are public,
   * the summary is not. `afterSummary`: all is public.
   */
  bulkPublishFails: "before" | "afterComments" | "afterDrafts" | "afterSummary" | undefined;
  /** GitLab records a change request before it publishes the comments, as its `ordered_review_decisions` flag makes it. */
  decidesFirst = false;
  /** Drafts GitLab leaves pending although it answered success. */
  keepsDraftsPending: number[] = [];
  cannotReadDraftsAfterPublish = false;
  cannotReadDrafts = false;
  /** A glab command that cannot even start, such as one that hits a limit of the machine. */
  cannotStart: (args: string[]) => boolean = () => false;
  /**
   * How many more requests GitLab takes in this minute. It refuses the ones after that, until a test gives it
   * requests again, as the next minute does.
   */
  requestsLeft = Number.POSITIVE_INFINITY;
  /** The requests GitLab refused for that limit. */
  readonly refusedForLimit: string[] = [];
  /**
   * How many times GitLab refuses to publish because the review has more notes than it takes in a minute. It checks
   * that before it publishes anything.
   */
  publishesOverNoteLimit = 0;
  /** The status of a publish that fails as `bulkPublishFails` says. */
  bulkPublishFailureStatus = 500;
  refuseApproval: string | undefined;
  /** GitLab records a plain review for someone who may not request changes. */
  mayRequestChanges = true;
  /** False for someone GitLab cannot add as a reviewer, such as the author. Their decision is only a system note. */
  listedAsReviewer = true;
  cloneFails: string | undefined;
  /** The commit a clone ends up at. Another one than the merge request's head means it cloned something else. */
  clonedHead = "head-sha";
  /** A pause before GitLab answers a command, for a test in which one answer has to come after another. */
  waitsBefore: (args: string[], input?: string) => Promise<void> | void = () => {};
  /** Where each command started (1) and ended (-1), in the order it happened. */
  readonly timeline: Array<{ args: string[]; step: 1 | -1 }> = [];
  private nextDraftId = 700;
  private publishAttempted = false;

  get writes() {
    return this.calls.filter(({ args }) => args.includes("--method")).map(({ args }) => `${args[args.indexOf("--method") + 1]} ${args[1]}`);
  }

  /** The most of the chosen commands that were running at the same moment. */
  mostAtOnce(chosen: (args: string[]) => boolean = () => true): number {
    let running = 0;
    let most = 0;
    for (const { args, step } of this.timeline) {
      if (!chosen(args)) continue;
      running += step;
      most = Math.max(most, running);
    }
    return most;
  }

  async run(command: string, args: string[], input?: string, options?: RunOptions): Promise<CommandResult> {
    this.calls.push({ command, args, input, options });
    this.timeline.push({ args, step: 1 });
    try {
      // An answer never comes in the moment the command starts.
      await this.waitsBefore(args, input);
      return this.answer(command, args, input);
    } finally {
      this.timeline.push({ args, step: -1 });
    }
  }

  private answer(command: string, args: string[], input?: string): CommandResult {
    if (command === "git") return this.git(args);
    if (command !== "glab") throw new Error(`Unexpected command: ${command}`);
    if (!this.installed) throw Object.assign(new Error("Executable not found in $PATH"), { code: "ENOENT" });
    if (this.cannotStart(args)) throw new Error("glab could not be started");
    if (args[0] === "--version") return ok("glab 1.128.0");
    // glab knows a server by its name alone.
    if (args.includes("--hostname") && args[args.indexOf("--hostname") + 1].includes(":")) {
      return { stdout: "", stderr: "error parsing --hostname: invalid hostname.", exitCode: 1 };
    }
    if (args[0] === "auth") return this.authenticated ? ok() : { stdout: "", stderr: "not authenticated", exitCode: 1 };
    if (args[0] === "mr" && args[1] === "diff") return ok(this.patch);
    if (args[0] === "repo" && args[1] === "clone") {
      return this.cloneFails ? { stdout: "", stderr: this.cloneFails, exitCode: 1 } : ok();
    }
    if (args[0] === "api") {
      // GitLab reads the fields of a body only when it is labelled as JSON.
      const labelled = args[args.indexOf("--header") + 1] === "Content-Type: application/json" && args.includes("--header");
      if (input !== undefined && !labelled) return failure(400, "400 Bad request - the body is not labelled as JSON");
      const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
      if (this.requestsLeft <= 0) {
        this.refusedForLimit.push(`${method} ${args[1]}`);
        return overLimit;
      }
      this.requestsLeft -= 1;
      return this.api(args[1], method, input);
    }
    throw new Error(`Unexpected glab command: ${args.join(" ")}`);
  }

  private git(args: string[]): CommandResult {
    if (args.includes("rev-parse")) return ok(`${this.clonedHead}\n`);
    if (args.includes("merge-base")) return ok("cloned-merge-base-sha\n");
    return ok();
  }

  private api(endpoint: string, method: string, input?: string): CommandResult {
    const mergeRequest = "projects/acme%2Fplatform%2Fwidgets/merge_requests/42";
    const project = "projects/acme%2Fplatform%2Fwidgets";
    const body = input ? JSON.parse(input) as Record<string, unknown> : {};
    const route = `${method} ${endpoint}`;

    if (route === "GET version") return ok(JSON.stringify({ version: this.version }));
    if (route === "GET user") return ok(JSON.stringify({ username: this.username, name: "The Reviewer" }));
    if (route === `GET ${mergeRequest}`) return ok(JSON.stringify(this.mergeRequest));
    if (route === `GET ${mergeRequest}/commits?per_page=100`) return lines(this.commits);
    if (route === `GET ${mergeRequest}/discussions?per_page=100`) return lines(this.discussions);
    if (route === `GET ${mergeRequest}/closes_issues?per_page=100`) return lines(this.closedIssues);
    if (route === `GET ${mergeRequest}/approvals`) return ok(JSON.stringify(this.approvals));
    if (route === `GET ${mergeRequest}/reviewers?per_page=100`) {
      return lines([
        { user: { username: "someone-else" }, state: "unreviewed" },
        ...(this.reviewerState && this.listedAsReviewer ? [{ user: { username: this.username }, state: this.reviewerState }] : []),
      ]);
    }
    const latest = endpoint.match(new RegExp(`^${mergeRequest}/notes\\?sort=desc&order_by=created_at&per_page=(\\d+)$`))?.[1];
    if (method === "GET" && latest) return ok(JSON.stringify([...this.notes].reverse().slice(0, Number(latest))));
    if (route === `GET ${mergeRequest}/draft_notes?per_page=100`) {
      if (this.cannotReadDrafts || (this.publishAttempted && this.cannotReadDraftsAfterPublish)) {
        return failure(500, "500 Internal Server Error");
      }
      return lines(this.drafts);
    }
    if (route === `POST ${mergeRequest}/draft_notes`) {
      const rejection = this.rejectDraft(body as { note: string });
      if (rejection) return failure(400, rejection);
      const draft = { id: this.nextDraftId++, note: String(body.note), position: body.position };
      this.drafts.push(draft);
      const placed = this.placesDraft(body.position as { new_path?: string });
      return ok(JSON.stringify({ ...draft, line_code: placed ? `line-${draft.id}` : null }));
    }
    const draftId = endpoint.match(new RegExp(`^${mergeRequest}/draft_notes/(\\d+)$`))?.[1];
    if (method === "DELETE" && draftId) {
      if (this.refuseDeletingDrafts) return failure(500, "500 Internal Server Error");
      this.drafts = this.drafts.filter((draft) => draft.id !== Number(draftId));
      return ok();
    }
    if (route === `POST ${mergeRequest}/draft_notes/bulk_publish`) return this.bulkPublish(body);
    if (route === `POST ${mergeRequest}/approve`) {
      if (this.refuseApproval) return failure(401, this.refuseApproval);
      this.approvedWith.push(body);
      this.reviewerState = "approved";
      return ok(JSON.stringify({ approved: true }));
    }
    if (route === "GET projects/99/pipelines/5/jobs?per_page=100") return lines(this.jobs);
    if (route === "GET projects/99/pipelines/5/bridges?per_page=100") return lines(this.bridges);
    if (this.issue && route === `GET ${project}/issues/7`) return ok(JSON.stringify(this.issue));
    if (this.issue && route === `GET ${project}/issues/7/notes?sort=asc&order_by=created_at&per_page=100`) return lines(this.issueNotes);
    const blob = endpoint.match(new RegExp(`^${project}/repository/blobs/([0-9a-f]+)/raw$`))?.[1];
    if (blob) return blob in this.blobs ? ok(this.blobs[blob]) : failure(404, "404 Blob Not Found");
    const file = endpoint.match(new RegExp(`^${project}/repository/files/(.+)/raw\\?ref=(.+)$`));
    if (file) {
      const key = `${decodeURIComponent(file[1])}@${decodeURIComponent(file[2])}`;
      return key in this.files ? ok(this.files[key]) : failure(404, "404 File Not Found");
    }
    return failure(404, "404 Not Found");
  }

  private bulkPublish(body: Record<string, unknown>): CommandResult {
    this.publishAttempted = true;
    this.bulkPublishRequests.push(body);
    if (this.publishesOverNoteLimit > 0) {
      this.publishesOverNoteLimit -= 1;
      return failure(429, "This endpoint has been requested too many times. Try again later.");
    }
    const failed = (message: string) => failure(this.bulkPublishFailureStatus, message);
    const decide = () => {
      if (body.reviewer_state === "requested_changes") this.reviewerState = this.mayRequestChanges ? "requested_changes" : "reviewed";
      else if (body.reviewer_state === "reviewed") this.reviewerState = "reviewed";
      else return;
      // GitLab writes the system note of the decision also for someone it does not list as a reviewer.
      this.addNote(this.reviewerState === "requested_changes" ? "requested changes" : "left review comments", true);
    };
    const decidesNow = this.decidesFirst && body.reviewer_state === "requested_changes";
    if (decidesNow) decide();
    if (this.bulkPublishFails === "before") return failed("500 Internal Server Error");
    const publishing = this.drafts.filter((draft) => !this.keepsDraftsPending.includes(draft.id));
    this.published.push(...publishing);
    for (const draft of publishing) this.addNote(draft.note, false);
    if (this.bulkPublishFails === "afterComments") return failed("500 Internal Server Error");
    this.drafts = this.drafts.filter((draft) => this.keepsDraftsPending.includes(draft.id));
    if (this.bulkPublishFails === "afterDrafts") return failure(422, "Note is too long");
    if (typeof body.note === "string") {
      this.summaries.push(body.note);
      this.addNote(body.note, false);
    }
    if (this.bulkPublishFails === "afterSummary") return failed("500 Internal Server Error");
    if (!decidesNow) decide();
    return ok();
  }

  private addNote(body: string, system: boolean): void {
    const id = Math.max(...this.notes.map((note) => note.id)) + 1;
    this.notes.push({ id, body, system, author: { username: this.username } });
  }
}
