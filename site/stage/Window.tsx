import { Lock } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The frame of the workspace as a visitor of the page sees it: the address it is served at, which is always
 * this machine. The workspace goes inside.
 */
export function Window({ children }: { children: ReactNode }) {
  return (
    <div className="window">
      <div className="window-bar" data-ui aria-hidden="true">
        <span className="window-address"><Lock size={11} /> 127.0.0.1:49971</span>
      </div>
      <div className="window-scenes">{children}</div>
    </div>
  );
}
