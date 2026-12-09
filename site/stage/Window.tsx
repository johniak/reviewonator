import { Lock } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The frame of the workspace as a visitor of the page sees it: the address it is served at, which is always
 * this machine. The workspace goes inside, under a pane of the page. A finger on the window lands on that pane
 * and scrolls the page: Safari on a phone otherwise lets it scroll what scrolls under it in the workspace,
 * whatever the page says of the frame.
 */
export function Window({ children }: { children: ReactNode }) {
  return (
    <div className="window">
      <div className="window-bar" data-ui aria-hidden="true">
        <span className="window-address"><Lock size={11} /> 127.0.0.1:49971</span>
      </div>
      <div className="window-scenes">
        {children}
        <div className="window-pane" aria-hidden="true" />
      </div>
    </div>
  );
}
