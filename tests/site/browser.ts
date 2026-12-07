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
