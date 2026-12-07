// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decide, shownReview, startingDemo, type Demo } from "../../site/demo";

const after = (...actions: Parameters<typeof decide>[1][]): Demo => actions.reduce(decide, startingDemo);

describe("the review a visitor decides on the page", () => {
  it("starts with nothing included, as the real workspace does", () => {
    expect(startingDemo).toMatchObject({ selected: [], rejected: [], confirmed: false, published: false });
  });

  it("includes a finding, and takes it out again on a second press", () => {
    expect(after({ type: "include", id: "S1" }).selected).toEqual(["S1"]);
    expect(after({ type: "include", id: "S1" }, { type: "include", id: "S1" }).selected).toEqual([]);
  });

  it("keeps a finding either included or rejected, never both", () => {
    const rejected = after({ type: "include", id: "S1" }, { type: "reject", id: "S1" });
    expect(rejected).toMatchObject({ selected: [], rejected: ["S1"] });
    expect(decide(rejected, { type: "include", id: "S1" })).toMatchObject({ selected: ["S1"], rejected: [] });
  });

  it("shows a review the page decides by itself only until the visitor has decided something", () => {
    expect(shownReview(startingDemo, 1)).toMatchObject({ selected: ["S1"], rejected: [] });
    expect(shownReview(startingDemo)).toMatchObject({ selected: ["S1", "S2"], rejected: ["S3"] });

    const theirs = after({ type: "reject", id: "S2" });
    expect(theirs).toMatchObject({ selected: [], rejected: ["S2"], touched: true });
    expect(shownReview(theirs)).toEqual(theirs);
  });

  it("starts the visitor's review from the decisions that were on the screen when they first decided", () => {
    const shown = { selected: ["S1", "S2"], rejected: [] };
    const theirs = after({ type: "reject", id: "S2", shown });
    expect(theirs).toMatchObject({ selected: ["S1"], rejected: ["S2"], touched: true });

    // From then on the review is theirs, whatever the page would have shown.
    expect(decide(theirs, { type: "include", id: "S3", shown: { selected: [], rejected: [] } }))
      .toMatchObject({ selected: ["S1", "S3"], rejected: ["S2"] });
  });

  it("keeps the visitor's wording of a comment and asks for the confirmation again", () => {
    const edited = after({ type: "confirm", confirmed: true }, { type: "edit", id: "S2", body: "Please cap the retries." });
    expect(edited).toMatchObject({ edits: { S2: "Please cap the retries." }, touched: true, confirmed: false });
  });

  it("publishes only after the confirmation is ticked", () => {
    expect(after({ type: "publish" }).published).toBe(false);
    expect(after({ type: "confirm", confirmed: true }, { type: "publish" }).published).toBe(true);
  });

  it("withdraws the confirmation when the review changes, so the visitor confirms what they see", () => {
    const changed = after({ type: "confirm", confirmed: true }, { type: "include", id: "S3" });
    expect(changed.confirmed).toBe(false);
  });

  it("keeps the page's own decisions on show when the visitor only confirms and publishes them", () => {
    const confirmed = after({ type: "confirm", confirmed: true }, { type: "publish" });
    expect(shownReview(confirmed)).toMatchObject({ selected: ["S1", "S2"], rejected: ["S3"], confirmed: true, published: true });
  });

  it("starts over on request", () => {
    const done = after({ type: "include", id: "S1" }, { type: "confirm", confirmed: true }, { type: "publish" });
    expect(decide(done, { type: "reset" })).toEqual(startingDemo);
  });
});
