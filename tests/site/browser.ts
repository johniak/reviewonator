/** The test browser's own controls for the screen and the visitor's system, so the page reads real media queries. */
type TestBrowser = {
  setViewport(viewport: { width?: number; height?: number }): void;
  settings: { device: { prefersReducedMotion: string; prefersColorScheme: string } };
};

const browser = (window as unknown as { happyDOM: TestBrowser }).happyDOM;

export const screens = {
  wide: () => browser.setViewport({ width: 1440, height: 900 }),
  phone: () => browser.setViewport({ width: 390, height: 844 }),
};

export function askForLessMotion(less: boolean): void {
  browser.settings.device.prefersReducedMotion = less ? "reduce" : "no-preference";
}

export function preferDark(dark: boolean): void {
  browser.settings.device.prefersColorScheme = dark ? "dark" : "light";
}

/** Back to the screen and the system every test starts with. */
export function resetBrowser(): void {
  browser.setViewport({ width: 1024, height: 768 });
  askForLessMotion(false);
  preferDark(false);
}

type Watcher = { callback: IntersectionObserverCallback; elements: Set<Element>; observer: IntersectionObserver };

/**
 * Stands in for the part of the browser that knows what is on the screen, which the test browser does not
 * lay out. `bringIntoView` tells every watcher of an element inside `container` that it is now on the screen.
 */
export function watchTheScreen(): { bringIntoView: (container: Element) => void; restore: () => void } {
  const original = globalThis.IntersectionObserver;
  const watchers = new Set<Watcher>();
  globalThis.IntersectionObserver = class {
    private readonly watcher: Watcher;
    constructor(callback: IntersectionObserverCallback) {
      this.watcher = { callback, elements: new Set(), observer: this as unknown as IntersectionObserver };
      watchers.add(this.watcher);
    }
    observe(element: Element) { this.watcher.elements.add(element); }
    unobserve(element: Element) { this.watcher.elements.delete(element); }
    disconnect() { watchers.delete(this.watcher); }
    takeRecords() { return []; }
  } as unknown as typeof IntersectionObserver;

  return {
    bringIntoView(container) {
      for (const watcher of [...watchers]) {
        const seen = [...watcher.elements].filter((element) => container === element || container.contains(element) || element.contains(container));
        if (seen.length === 0) continue;
        watcher.callback(seen.map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry), watcher.observer);
      }
    },
    restore() { globalThis.IntersectionObserver = original; },
  };
}

/**
 * A browser's storage for one test. Node has a `localStorage` of its own that hides the test browser's and holds
 * nothing without a file, so the page gets this one. Returns the function that takes it away again.
 */
export function provideStorage(): () => void {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, String(value)),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  return () => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  };
}

type FrameLoader = { settings: { fetch: { interceptor: unknown } } };

/** A window of the page as a test sees it: what its address asked for, what the page told it, and its own voice. */
export type OpenedFrame = {
  element: HTMLIFrameElement;
  asked: URLSearchParams;
  /** Everything the page has told the workspace since it opened, oldest first. */
  told: Array<Record<string, unknown>>;
  /** Tells the page something, as the workspace in the frame does. */
  say(news: Record<string, unknown>): void;
};

const opened = new WeakMap<HTMLIFrameElement, OpenedFrame>();

/**
 * The test browser has no server to load the document of a frame from, so every frame gets an empty page. The
 * frame is then a real window of its own, and the page and the test talk to it as to the real one.
 * Returns the function that takes the empty page away again.
 */
export function loadEmptyFrames(): () => void {
  const loader = (window as unknown as { happyDOM: FrameLoader }).happyDOM;
  const before = loader.settings.fetch.interceptor;
  loader.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request, window: asking }: { request: Request; window: typeof globalThis }) =>
      new URL(request.url).pathname.endsWith("/workspace/index.html")
        ? new asking.Response("<!doctype html><title>An empty frame</title>", { headers: { "content-type": "text/html" } })
        : undefined,
  };
  return () => { loader.settings.fetch.interceptor = before; };
}

/** Waits until the frame has its page, and then listens to what the page around it says. */
export async function openFrame(element: HTMLIFrameElement): Promise<OpenedFrame> {
  const known = opened.get(element);
  if (known) return known;
  for (let waited = 0; element.contentDocument?.title !== "An empty frame"; waited += 5) {
    if (!element.isConnected) throw new Error(`The frame ${element.src} left the page before it loaded.`);
    if (waited > 1_000) throw new Error(`The frame ${element.src} did not load.`);
    await new Promise((done) => setTimeout(done, 5));
  }
  const inside = element.contentWindow!;
  const frame: OpenedFrame = {
    element,
    asked: new URL(inside.location.href).searchParams,
    told: [],
    say: (news) => inside.parent.postMessage({ workspace: { frame: frame.asked.get("frame"), ...news } }, window.location.origin),
  };
  inside.addEventListener("message", (event) => frame.told.push((event as MessageEvent).data.workspace));
  opened.set(element, frame);
  return frame;
}
