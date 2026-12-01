import { z } from "zod";
import type { PullRequestDiscussionItem, ReviewThreadState } from "../domain/discussion";

export const gitLabUserSchema = z.object({
  username: z.string(),
  name: z.string().optional(),
  avatar_url: z.string().nullable().optional(),
});

const noteSchema = z.object({
  id: z.number(),
  type: z.string().nullable().optional(),
  body: z.string(),
  author: gitLabUserSchema,
  created_at: z.string(),
  system: z.boolean(),
  resolved: z.boolean().optional(),
  position: z.object({
    new_path: z.string().nullable().optional(),
    old_path: z.string().nullable().optional(),
    new_line: z.number().nullable().optional(),
    old_line: z.number().nullable().optional(),
    head_sha: z.string().nullable().optional(),
  }).nullable().optional(),
});

export const gitLabDiscussionSchema = z.object({ notes: z.array(noteSchema) });

export type GitLabDiscussion = z.infer<typeof gitLabDiscussionSchema>;
type GitLabNote = z.infer<typeof noteSchema>;

/** The system note GitLab writes when someone requests changes. */
export const changeRequestNote = "requested changes";

// GitLab has no review objects. It records an approval and a change request as these system notes.
const reviewStates: Record<string, string> = {
  "approved this merge request": "APPROVED",
  [changeRequestNote]: "CHANGES_REQUESTED",
};

/**
 * Turns the discussions of a merge request into the timeline a session shows, plus the state of each diff thread.
 * Other system notes, such as "added 2 commits", are left out.
 */
export function parseMergeRequestDiscussion(
  discussions: GitLabDiscussion[],
  mergeRequest: { url: string; headSha: string },
): { items: PullRequestDiscussionItem[]; threads: ReviewThreadState[] } {
  const items: PullRequestDiscussionItem[] = [];
  const threads: ReviewThreadState[] = [];
  const common = (note: GitLabNote) => ({
    author: {
      login: note.author.username,
      ...(note.author.avatar_url ? { avatarUrl: note.author.avatar_url } : {}),
    },
    body: note.body,
    createdAt: note.created_at,
    url: `${mergeRequest.url}#note_${note.id}`,
  });

  for (const discussion of discussions) {
    let root: GitLabNote | undefined;
    for (const note of discussion.notes) {
      if (note.system) {
        const state = reviewStates[note.body];
        if (state) items.push({ ...common(note), id: `review-${note.id}`, kind: "review", body: "", state });
        continue;
      }
      if (note.type !== "DiffNote" || !note.position) {
        items.push({ ...common(note), id: `conversation-${note.id}`, kind: "conversation" });
        continue;
      }
      const { position } = note;
      // GitLab moves a comment along with its line. One it could not move still points at an older head.
      const outdated = position.head_sha !== mergeRequest.headSha;
      const line = position.new_line ?? position.old_line ?? undefined;
      items.push({
        ...common(note),
        id: `inline-${note.id}`,
        kind: "inline",
        path: position.new_path ?? position.old_path ?? "",
        ...(line !== undefined ? { line, side: position.new_line != null ? "RIGHT" : "LEFT" } : {}),
        ...(outdated ? { outdated: true } : {}),
        ...(root ? { replyToId: root.id } : {}),
      });
      if (!root) {
        root = note;
        threads.push({ rootCommentId: note.id, resolved: note.resolved ?? false, outdated });
      }
    }
  }
  return { items: items.sort((left, right) => left.createdAt.localeCompare(right.createdAt)), threads };
}
