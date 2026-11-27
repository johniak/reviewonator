import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NewerHeadNotice } from "../../web/components/NewerHeadNotice";

describe("NewerHeadNotice", () => {
  it("explains that publishing will fail when newer commits exist", () => {
    render(<NewerHeadNotice newerHeadSha="abc1234" />);

    expect(screen.getByRole("status")).toHaveTextContent("New commits were pushed after this review.");
    expect(screen.getByText("Publishing will fail. Cancel this review and review the pull request again.")).toBeVisible();
  });

  it("renders nothing without a newer head", () => {
    const { container } = render(<NewerHeadNotice newerHeadSha={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
