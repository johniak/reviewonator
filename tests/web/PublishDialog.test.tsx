import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PublishDialog } from "../../web/components/PublishDialog";
import { review } from "../fixtures";

describe("PublishDialog", () => {
  it("never squeezes or scrolls the included comments inside the dialog body", () => {
    const styles = readFileSync("web/styles.css", "utf8");
    const rule = (selector: string) => styles.match(new RegExp(`\\n${selector.replace(".", "\\.")} \\{([^}]*)\\}`))?.[1] ?? "";

    expect(rule(".publish-content")).toContain("overflow-y: auto");
    expect(rule(".publish-comments")).not.toContain("min-height");
    expect(rule(".publish-comments")).not.toMatch(/overflow(-y)?: (hidden|auto|scroll)/);
    expect(rule(".publish-comment-list")).not.toContain("max-height");
    expect(rule(".publish-comment-list")).not.toContain("overflow-y");
  });

  it("shows the exact selected content and requires confirmation", async () => {
    const onPublish = vi.fn();
    render(
      <PublishDialog
        open
        comments={review.comments}
        reviewerLanguage="German"
        initialBody={review.summary}
        initialEvent="REQUEST_CHANGES"
        publishing={false}
        error={null}
        onOpenChange={vi.fn()}
        onPublish={onPublish}
      />,
    );

    const publish = screen.getByRole("button", { name: "Publish review" });
    expect(publish).toBeDisabled();
    // On GitHub a review without a decision changes nothing else, so the option says nothing more.
    expect(screen.getByRole("radio", { name: /Comment/ })).toHaveAccessibleName("Comment Submit feedback without a formal decision.");
    expect(screen.getByText("src/example.ts:2")).toBeVisible();
    expect(screen.getByText("General comment")).toBeVisible();
    expect(screen.getByText(review.comments[0].body)).toBeVisible();
    const includedComments = screen.getByRole("region", { name: "Included comments list" });
    expect(includedComments).toHaveClass("publish-comment-list");
    expect(includedComments).toHaveAttribute("tabindex", "0");
    expect(includedComments).toContainElement(screen.getByText(review.comments[0].body));
    expect(screen.queryByText(review.comments[0].reviewerExplanation!)).not.toBeInTheDocument();
    expect(screen.getByText(/Private German explanations are excluded/)).toBeVisible();

    await userEvent.click(screen.getByRole("radio", { name: /Approve/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /I confirm/ }));
    await userEvent.click(publish);

    expect(onPublish).toHaveBeenCalledWith({ body: review.summary, event: "APPROVE" });
  });

  it("allows approval with an empty GitHub body", async () => {
    const onPublish = vi.fn();
    render(
      <PublishDialog
        open
        comments={[]}
        initialBody="Summary"
        initialEvent="APPROVE"
        publishing={false}
        error={null}
        onOpenChange={vi.fn()}
        onPublish={onPublish}
      />,
    );
    const body = screen.getByRole("textbox", { name: /Review summary posted to GitHub/ });
    await userEvent.clear(body);
    await userEvent.click(screen.getByRole("checkbox", { name: /I confirm/ }));
    await userEvent.click(screen.getByRole("button", { name: "Publish review" }));
    expect(onPublish).toHaveBeenCalledWith({ body: "", event: "APPROVE" });
  });

  it("publishes an empty non-approval summary without adding fallback text", async () => {
    const onPublish = vi.fn();
    render(
      <PublishDialog
        open
        comments={[]}
        initialBody="Summary"
        initialEvent="REQUEST_CHANGES"
        publishing={false}
        error={null}
        onOpenChange={vi.fn()}
        onPublish={onPublish}
      />,
    );
    const body = screen.getByRole("textbox", { name: "Review summary posted to GitHub (optional)" });
    await userEvent.clear(body);
    await userEvent.click(screen.getByRole("checkbox", { name: /I confirm/ }));
    expect(screen.queryByText(/Reviewonator will post:/)).not.toBeInTheDocument();
    const publish = screen.getByRole("button", { name: "Publish review" });
    expect(publish).toBeEnabled();
    await userEvent.click(publish);
    expect(onPublish).toHaveBeenCalledWith({ body: "", event: "REQUEST_CHANGES" });
  });
});
