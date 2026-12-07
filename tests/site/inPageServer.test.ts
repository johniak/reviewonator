import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewSession } from "../../src/server/session";
import { serveInPage } from "../../site/workspace/inPageServer";
import { review, SampleHost } from "../../site/workspace/sample";
import { api } from "../../web/api";

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
  window.location.hash = "";
});

/** The network of the test: it answers nothing and keeps what it was asked for. */
function watchTheNetwork(): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    asked.push(input instanceof Request ? input.url : input.toString());
    return Promise.resolve(new Response("from the network"));
  });
  return asked;
}

async function openSession() {
  const host = new SampleHost({ pause: 0 });
  const { pullRequest, patch, discussion, viewedFiles } = await host.loadPullRequest();
  return new ReviewSession(pullRequest, patch, review, host, discussion, true, viewedFiles);
}

describe("the server inside the page", () => {
  it("answers the workspace's own requests from the session, and none of them reaches the network", async () => {
    const asked = watchTheNetwork();
    const session = await openSession();
    stop = serveInPage(session).stop;

    expect((await api.loadSession()).pullRequest.title).toBe("Make payment retries resilient");
    expect((await api.loadFileContext("src/config.ts")).newContent).toBe(readFileSync("tests/e2e/fixtures/config.new.txt", "utf8"));
    expect((await api.addComment({ path: "src/config.ts", line: 3, side: "RIGHT", body: "Why 250?" })).session.review.comments).toHaveLength(4);
    expect(session.review.comments.at(-1)).toMatchObject({ id: "H1", body: "Why 250?" });
    expect((await api.loadUpdateNotice()).notice).toBeNull();
    expect(asked).toEqual([]);
  });

  it("tells the workspace when the session changes, as the stream of the real server does", async () => {
    watchTheNetwork();
    const session = await openSession();
    const server = serveInPage(session);
    stop = server.stop;
    const heard: string[] = [];
    let listening = false;
    void server.listening.then(() => { listening = true; });
    await Promise.resolve();
    expect(listening).toBe(false);
    const close = api.subscribeToSession(() => heard.push("changed"), () => heard.push("lost"), () => heard.push("ready"));
    await server.listening;

    await vi.waitFor(() => expect(heard).toEqual(["ready"]));
    session.addUserComment({ path: "src/config.ts", line: 3, side: "RIGHT", body: "Why 250?" });
    await vi.waitFor(() => expect(heard).toEqual(["ready", "changed"]));

    close();
    session.addUserComment({ path: "src/config.ts", line: 4, side: "RIGHT", body: "And this?" });
    await new Promise((done) => setTimeout(done, 10));
    expect(heard).toEqual(["ready", "changed"]);
  });

  it("leaves every other request to the browser", async () => {
    const asked = watchTheNetwork();
    stop = serveInPage(await openSession()).stop;

    expect(await (await fetch("./assets/grammar.js")).text()).toBe("from the network");
    expect(asked).toEqual(["./assets/grammar.js"]);
  });

  it("gives the page back what it replaced when it stops", async () => {
    watchTheNetwork();
    const browserFetch = globalThis.fetch;
    const browserEvents = globalThis.EventSource;
    serveInPage(await openSession()).stop();

    expect(globalThis.fetch).toBe(browserFetch);
    expect(globalThis.EventSource).toBe(browserEvents);
  });
});
