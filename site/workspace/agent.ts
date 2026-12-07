import type { ReviewDocument } from "../../src/domain/review";
import type { AgentWaitResult } from "../../src/server/session";

type AgentRequest = Extract<AgentWaitResult, { status: "revision_requested" }>;

/** Asks the server as the `deliver`, `wait`, and `respond` commands of the real agent do. */
async function ask<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${window.location.hash.slice(1)}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const answer = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? "The sample agent was refused.");
  return answer;
}

/** The agent of the page. It has the sample review and nothing else, and it talks to the session as any agent. */
export const agent = {
  deliver: (review: ReviewDocument, final: boolean) => ask<unknown>("/api/agent/deliver", { review, final }),
  wait: () => ask<AgentWaitResult>("/api/agent/wait"),
  respond: (review: ReviewDocument) => ask<unknown>("/api/agent/respond", review),
};

/**
 * The review a request came with, with one reply of the agent to each message the reviewer sent. `rewritten`
 * holds the new wording of a finding the agent changed while answering, by the finding's ID.
 */
export function answered(request: AgentRequest, reply: string, rewritten: Record<string, string> = {}): ReviewDocument {
  const findings = new Set(request.requests.map(({ commentId }) => commentId));
  const threads = new Set([
    ...request.newThreads.map(({ id }) => id),
    ...request.threadReplies.map(({ threadId }) => threadId),
  ]);
  const message = () => ({ id: crypto.randomUUID(), author: "agent" as const, body: reply });
  return {
    ...request.review,
    comments: request.review.comments.map((finding) => findings.has(finding.id)
      ? { ...finding, body: rewritten[finding.id] ?? finding.body, discussion: [...(finding.discussion ?? []), message()] }
      : finding),
    userThreads: request.review.userThreads.map((thread) => threads.has(thread.id)
      ? { ...thread, messages: [...thread.messages, message()] }
      : thread),
  };
}
