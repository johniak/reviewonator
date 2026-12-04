import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

type Props = {
  open: boolean;
  /** The id of the list this heading shows and hides. */
  controls: string;
  onToggle: () => void;
  className?: string;
  count: ReactNode;
  children: ReactNode;
};

/** The heading of a navigation section that folds away, so the sections under it get its room. */
export function FoldingHeading({ open, controls, onToggle, className, count, children }: Props) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className={["panel-section-heading", className].filter(Boolean).join(" ")}>
      <button
        type="button"
        className="panel-section-toggle"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
      >
        <span>{children}</span>
        <Chevron className="panel-section-chevron" aria-hidden="true" size={14} />
      </button>
      <strong>{count}</strong>
    </div>
  );
}
