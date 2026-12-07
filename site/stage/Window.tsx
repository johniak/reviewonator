import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import markDark from "../../web/brand/mark-dark.png";
import markLight from "../../web/brand/mark-light.png";
import { pullRequest } from "../content";

/**
 * The frame of the workspace as a visitor of the page sees it: the address it is served at, which is always
 * this machine, and the header of the application. The scenes go inside.
 */
export function Window({ dark, children }: { dark: boolean; children: ReactNode }) {
  return (
    <div className="window" data-ui>
      <div className="window-bar" aria-hidden="true">
        <span className="window-address"><Lock size={11} /> 127.0.0.1:49971</span>
      </div>
      <div className="app-header window-header" aria-hidden="true">
        <div className="brand-lockup">
          <img className="brand-mark" src={dark ? markDark : markLight} alt="" />
          <strong>Reviewonator</strong>
        </div>
        <div className="pr-heading">
          <span>#{pullRequest.number}</span>
          <strong className="window-title">{pullRequest.title}</strong>
        </div>
        <div className="header-tools">
          <div className="diff-stats">
            <span className="additions">+{pullRequest.additions}</span>
            <span className="deletions">−{pullRequest.deletions}</span>
          </div>
        </div>
      </div>
      <div className="window-scenes">{children}</div>
    </div>
  );
}
