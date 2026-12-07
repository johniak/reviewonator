import type { ReviewEvent } from "../src/domain/review";

/** What was decided about the findings. */
export type Decisions = { selected: readonly string[]; rejected: readonly string[] };

/** The review a visitor decides in the window of the page. It follows the rules of the real workspace. */
export type Demo = {
  selected: string[];
  rejected: string[];
  /** The visitor's own wording of a comment, by the id of the finding. */
  edits: Record<string, string>;
  /** True once the visitor has changed the review. Until then the page shows decisions of its own. */
  touched: boolean;
  event: ReviewEvent;
  confirmed: boolean;
  published: boolean;
};

/** `shown` is what the page showed when the visitor acted. Their review starts from it. */
export type DemoAction =
  | { type: "include"; id: string; shown?: Decisions }
  | { type: "reject"; id: string; shown?: Decisions }
  | { type: "edit"; id: string; body: string; shown?: Decisions }
  | { type: "event"; event: ReviewEvent }
  | { type: "confirm"; confirmed: boolean }
  | { type: "publish" }
  | { type: "reset" };

export const startingDemo: Demo = {
  selected: [],
  rejected: [],
  edits: {},
  touched: false,
  event: "REQUEST_CHANGES",
  confirmed: false,
  published: false,
};

const without = (ids: string[], id: string) => ids.filter((other) => other !== id);
const toggled = (ids: string[], id: string) => (ids.includes(id) ? without(ids, id) : [...ids, id]);

/** The review as the visitor's own. A changed review has to be confirmed again: the confirmation is for what is on the screen. */
function takenOver(demo: Demo, shown?: Decisions): Demo {
  const decisions = demo.touched || !shown ? demo : { selected: [...shown.selected], rejected: [...shown.rejected] };
  return { ...demo, selected: decisions.selected, rejected: decisions.rejected, touched: true, confirmed: false };
}

export function decide(demo: Demo, action: DemoAction): Demo {
  switch (action.type) {
    case "include": {
      const theirs = takenOver(demo, action.shown);
      return { ...theirs, selected: toggled(theirs.selected, action.id), rejected: without(theirs.rejected, action.id) };
    }
    case "reject": {
      const theirs = takenOver(demo, action.shown);
      return { ...theirs, rejected: toggled(theirs.rejected, action.id), selected: without(theirs.selected, action.id) };
    }
    case "edit": {
      const theirs = takenOver(demo, action.shown);
      return { ...theirs, edits: { ...theirs.edits, [action.id]: action.body } };
    }
    case "event":
      return { ...demo, confirmed: false, event: action.event };
    case "confirm":
      return { ...demo, confirmed: action.confirmed };
    case "publish":
      return demo.confirmed ? { ...demo, published: true } : demo;
    case "reset":
      return startingDemo;
  }
}

/** The decisions the page shows while the visitor has made none: two findings included and one rejected. */
export const scriptedDecisions: readonly Decisions[] = [
  { selected: [], rejected: [] },
  { selected: ["S1"], rejected: [] },
  { selected: ["S1", "S2"], rejected: [] },
  { selected: ["S1", "S2"], rejected: ["S3"] },
];

/** The review to show: the visitor's own once they have changed it, else the page's at that step. */
export function shownReview(demo: Demo, step: number = scriptedDecisions.length - 1): Demo {
  if (demo.touched) return demo;
  const { selected, rejected } = scriptedDecisions[Math.min(step, scriptedDecisions.length - 1)];
  return { ...demo, selected: [...selected], rejected: [...rejected] };
}
