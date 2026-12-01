import { z } from "zod";
import type { GitHubRepository } from "./pull-request";

/** What `reviewonator issue view` prints for the review agent. Every host fills the same fields. */
export const issueSchema = z.strictObject({
  url: z.url(),
  number: z.number(),
  title: z.string(),
  body: z.string(),
  state: z.enum(["open", "closed"]),
  author: z.string(),
  comments: z.array(z.strictObject({
    author: z.string(),
    body: z.string(),
    createdAt: z.string(),
  })),
});

export type Issue = z.infer<typeof issueSchema>;

export function parseIssueUrl(issueUrl: string): GitHubRepository & { number: number } {
  const url = new URL(issueUrl);
  const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/);
  if (url.hostname !== "github.com" || !match) {
    throw new Error("Expected a URL in the form https://github.com/owner/repository/issues/123");
  }
  return { owner: match[1], name: match[2], number: Number(match[3]) };
}
