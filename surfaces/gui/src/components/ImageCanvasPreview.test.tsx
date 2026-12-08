import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ImageCanvasPreview } from "./ImageCanvasPreview";

afterEach(() => cleanup());

describe("ImageCanvasPreview", () => {
  it("renders canvas with grid on by default and toggles grid", () => {
    const { container } = render(<ImageCanvasPreview src="data:image/png;base64,aaaa" />);
    const root = within(container);
    const canvas = root.getByTestId("artifact-image-canvas");
    expect(canvas.className).toContain("has-grid");

    fireEvent.click(root.getByTestId("artifact-grid-toggle"));
    expect(canvas.className).not.toContain("has-grid");
  });

  it("exposes zoom menu with fit and scale steps", () => {
    const { container } = render(<ImageCanvasPreview src="data:image/png;base64,aaaa" />);
    const root = within(container);
    fireEvent.click(root.getByTestId("artifact-zoom"));
    const options = root.getAllByRole("option");
    expect(options.map((el) => el.textContent)).toEqual([
      "Fit",
      "25%",
      "50%",
      "100%",
      "150%",
      "200%",
      "300%",
    ]);
    expect(root.getByTestId("artifact-zoom-in")).toBeTruthy();
    expect(root.getByTestId("artifact-zoom-out")).toBeTruthy();
  });
});
