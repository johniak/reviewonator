import { createApp } from "../../src/server/app";
import type { ReviewSession } from "../../src/server/session";

/** The token of the one session of this page. It guards nothing here: the session never leaves the page. */
const token = "in-this-page";

export type InPageServer = {
  stop(): void;
  /** Settles once the workspace follows the session's changes. What changes before that, the workspace does not hear. */
  listening: Promise<void>;
};

/**
 * Runs Reviewonator's own server inside the page: the workspace asks `/api/…` as it always does, and the real
 * application answers from the session, with no request sent anywhere.
 */
export function serveInPage(session: ReviewSession): InPageServer {
  const server = createApp({ html: "", favicon: "", token, session });
  const browser = { fetch: globalThis.fetch, EventSource: globalThis.EventSource };
  let heard!: () => void;
  const listening = new Promise<void>((done) => { heard = done; });

  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const address = new URL(input instanceof Request ? input.url : input.toString(), window.location.href);
    return address.pathname.startsWith("/api/")
      ? Promise.resolve(server.request(`${address.pathname}${address.search}`, input instanceof Request ? input : init))
      : browser.fetch(input, init);
  }) as typeof fetch;

  /** The stream of `/api/events`: `ready` once it is open, then `session` each time the session changed. */
  globalThis.EventSource = class extends EventTarget {
    onerror: ((event: Event) => void) | null = null;
    private open = true;

    constructor(_address: string | URL) {
      super();
      heard();
      void this.follow();
    }

    private async follow() {
      let version = session.version;
      await Promise.resolve();
      if (this.open) this.dispatchEvent(new MessageEvent("ready", { data: String(version) }));
      for (;;) {
        const next = await session.waitForChange(version);
        if (next === null || !this.open) return;
        version = next;
        this.dispatchEvent(new MessageEvent("session", { data: String(version) }));
      }
    }

    close() {
      this.open = false;
    }
  } as unknown as typeof EventSource;

  // The workspace reads its token from the address. Replacing the entry keeps the visitor's Back button theirs.
  window.history.replaceState(null, "", `#${token}`);

  return {
    listening,
    stop() {
      globalThis.fetch = browser.fetch;
      globalThis.EventSource = browser.EventSource;
    },
  };
}
