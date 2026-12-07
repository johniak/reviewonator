import { readFileSync } from "node:fs";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { links } from "../../site/content";
import { Page } from "../../site/Page";
import { shots } from "../../site/sections/FullSize";
import { published } from "../../site/sections/HowItWorks";
import { ways } from "../../site/sections/Install";
import { askForLessMotion, preferDark, provideStorage, resetBrowser, screens, watchTheScreen } from "./browser";

let takeStorageAway: () => void;
beforeEach(() => { takeStorageAway = provideStorage(); });

afterEach(() => {
  takeStorageAway();
  resetBrowser();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.palette;
  document.documentElement.classList.remove("has-reveal");
});

function renderPage() {
  screens.phone();
  askForLessMotion(true);
  return render(<Page />);
}

describe("the page about Reviewonator", () => {
  it("has one main heading and names what the product is right under it", () => {
    renderPage();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("AI review, human decision.");
    expect(heading.nextElementSibling).toHaveTextContent(/opens an AI review of your pull request as a workspace on your own machine/);
  });

  it("shows GitHub's mark on the link to the repository", () => {
    renderPage();
    const link = screen.getByRole("link", { name: "View on GitHub" });
    expect(link).toHaveAttribute("href", links.repository);
    // The mark is a picture beside the words: the words stay the name of the link.
    expect(link.querySelector("svg.github-mark")).toHaveAttribute("aria-hidden", "true");
  });

  it("is linked from the README, at the address GitHub Pages serves it from", () => {
    expect(readFileSync("README.md", "utf8")).toContain("(https://johniak.github.io/reviewonator/)");
  });

  it("links to no other site than the project's own repository", () => {
    renderPage();
    const addresses = [...document.querySelectorAll("a[href]")].map((link) => link.getAttribute("href")!);
    expect(addresses.length).toBeGreaterThan(8);
    expect(addresses.filter((address) => /^[a-z]+:/i.test(address) && !address.startsWith(links.repository))).toEqual([]);
  });

  it("tells the path of one review in five steps", () => {
    renderPage();
    const steps = within(screen.getByRole("region", { name: "One command starts it" })).getAllByRole("listitem");
    expect(steps.map((step) => within(step).getByRole("heading").textContent)).toEqual([
      "You give your agent a link",
      "The agent reads the change",
      "The workspace opens in your browser",
      "You read, ask and decide",
      "You confirm, and it is published as you",
    ]);
  });
});

describe("the end of the path", () => {
  it("shows the one line the command prints for the agent, as the application shapes it", () => {
    renderPage();
    const steps = within(screen.getByRole("region", { name: "One command starts it" })).getAllByRole("listitem");
    const line = steps.at(-1)!.querySelector("pre")!.textContent!;
    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual(published);
    // The same answer the stand-in for GitHub gives in the end-to-end tests.
    expect(readFileSync("tests/e2e/fixtures/gh", "utf8")).toContain(`"html_url":"${published.status === "published" && published.review.url}"`);
  });
});

describe("the workspace at full size", () => {
  it("shows the screenshot the visitor chose, with words for what is in it", async () => {
    renderPage();
    const gallery = within(screen.getByRole("region", { name: "The whole workspace" }));
    const picture = () => gallery.getByRole("img");
    expect(picture()).toHaveAccessibleName(/list of findings on the left/);
    expect(gallery.getByRole("button", { name: /^The review/ })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(gallery.getByRole("button", { name: /^The last step/ }));

    expect(picture()).toHaveAccessibleName(/publish dialog over the workspace/);
    expect(gallery.getByRole("button", { name: /^The last step/ })).toHaveAttribute("aria-pressed", "true");
    expect(gallery.getByRole("button", { name: /^The review/ })).toHaveAttribute("aria-pressed", "false");
    expect(gallery.getByRole("link")).toHaveAttribute("href", picture().getAttribute("src"));
  });

  it("says beside each choice what its screenshot shows", () => {
    renderPage();
    const gallery = within(screen.getByRole("region", { name: "The whole workspace" }));
    expect(gallery.getAllByRole("button").map((choice) => choice.textContent)).toEqual(shots.map((shot) => shot.name + shot.caption));
  });

  it("uses the screenshots the README shows", () => {
    const readme = readFileSync("README.md", "utf8") + readFileSync("docs/features.md", "utf8");
    for (const shot of shots) expect(readme).toContain(`assets/${shot.picture.split("/").pop()}`);
  });
});

describe("installing from the page", () => {
  it("gives the commands exactly as the README gives them", () => {
    const readme = readFileSync("README.md", "utf8");
    for (const way of ways) for (const command of way.commands) expect(readme, command).toContain(command);
  });

  it("shows the commands of the chosen way and copies them", async () => {
    const user = userEvent.setup();
    renderPage();
    const install = within(screen.getByRole("region", { name: "Install Reviewonator" }));
    expect(install.getByText(/brew install johniak\/tap\/reviewonator/)).toBeVisible();

    await user.click(install.getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe(ways[0].commands.join("\n"));
    expect(install.getByRole("button", { name: "Copied" })).toBeVisible();

    await user.click(install.getByRole("button", { name: "Install script" }));
    expect(install.getByRole("button", { name: "Install script" })).toHaveAttribute("aria-pressed", "true");
    expect(install.queryByText(/brew install/)).not.toBeInTheDocument();
    expect(install.getByText(/releases\/latest\/download\/install\.sh/)).toBeVisible();
    expect(install.getByRole("button", { name: "Copy" })).toBeVisible();
  });
});

describe("the look of the page", () => {
  const scheme = () => within(screen.getByRole("group", { name: "Colour scheme of this page" }));
  const palette = () => within(screen.getByRole("group", { name: "Colour theme of this page" }));

  it("follows the visitor's system until they choose", async () => {
    preferDark(true);
    renderPage();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(scheme().getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(scheme().getByRole("button", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("wears the workspace's second theme on request", async () => {
    renderPage();
    expect(document.documentElement.dataset.palette).toBe("copper");
    await userEvent.click(palette().getByRole("button", { name: "Slate" }));
    expect(document.documentElement.dataset.palette).toBe("slate");
  });

  it("remembers the choice for the next visit", async () => {
    const first = renderPage();
    await userEvent.click(scheme().getByRole("button", { name: "Dark" }));
    await userEvent.click(palette().getByRole("button", { name: "Slate" }));
    first.unmount();

    renderPage();
    expect(document.documentElement.dataset).toMatchObject({ theme: "dark", palette: "slate" });
    expect(scheme().getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  });

  it("applies a remembered choice before the first paint, with the same rules as the page", () => {
    // The script in the head of the page runs before React. It has to agree with site/appearance.ts.
    const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync("site/index.html", "utf8"))![1];
    const apply = (saved: string | null, dark: boolean) => {
      localStorage.clear();
      if (saved) localStorage.setItem("reviewonator-page", saved);
      preferDark(dark);
      new Function(script)();
      return { ...document.documentElement.dataset };
    };

    expect(apply(null, false)).toMatchObject({ theme: "light", palette: "copper" });
    expect(apply(null, true)).toMatchObject({ theme: "dark", palette: "copper" });
    expect(apply('{"theme":"light","palette":"slate"}', true)).toMatchObject({ theme: "light", palette: "slate" });
    expect(apply('{"theme":"system","palette":"copper"}', true)).toMatchObject({ theme: "dark", palette: "copper" });
    expect(apply("not json", false)).toMatchObject({ theme: "light", palette: "copper" });
  });
});

describe("the parts that come into view", () => {
  it("stay hidden until the visitor scrolls to their section", () => {
    const view = watchTheScreen();
    try {
      renderPage();
      const features = screen.getByRole("region", { name: "Fits the way you already work" });
      const tile = features.querySelector("article[data-reveal]")!;
      expect(document.documentElement).toHaveClass("has-reveal");
      expect(tile).not.toHaveAttribute("data-reveal", "shown");

      act(() => view.bringIntoView(features));
      expect(tile).toHaveAttribute("data-reveal", "shown");
    } finally {
      view.restore();
    }
  });
});
