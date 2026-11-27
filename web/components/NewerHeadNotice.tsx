import { TriangleAlert } from "lucide-react";

/** Shown when the pull request moved on after this review began, so publishing would be refused. */
export function NewerHeadNotice({ newerHeadSha }: { newerHeadSha: string | null }) {
  if (!newerHeadSha) return null;
  return (
    <div className="newer-head-notice" role="status">
      <TriangleAlert aria-hidden="true" size={16} />
      <div>
        <strong>New commits were pushed after this review.</strong>
        <p>Publishing will fail. Cancel this review and review the pull request again.</p>
      </div>
    </div>
  );
}
