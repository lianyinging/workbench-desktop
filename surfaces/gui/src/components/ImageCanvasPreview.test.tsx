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
    expect(canvas.getAttribute("data-mode")).toBe("browse");

    fireEvent.click(root.getByTestId("artifact-grid-toggle"));
    expect(canvas.className).not.toContain("has-grid");
  });

  it("switches browse / edit / paint modes without remounting chrome", () => {
    const { container } = render(<ImageCanvasPreview src="data:image/png;base64,aaaa" />);
    const root = within(container);
    const canvas = root.getByTestId("artifact-image-canvas");
    expect(root.getByTestId("artifact-mode-browse").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(root.getByTestId("artifact-mode-edit"));
    expect(canvas.getAttribute("data-mode")).toBe("edit");
    expect(canvas.className).toContain("mode-edit");
    // Mode + edit tools live in the shared right chrome (no separate left tip bar).
    expect(root.getByTestId("artifact-canvas-tools").contains(root.getByTestId("artifact-mode-switch"))).toBe(
      true,
    );
    expect(root.getByTestId("artifact-edit-tools")).toBeTruthy();
    expect(root.getByTestId("artifact-edit-lock-ratio").getAttribute("aria-pressed")).toBe("true");
    expect(root.getByTestId("artifact-edit-rotate-cw")).toBeTruthy();
    expect(root.getByTestId("artifact-edit-flip-h")).toBeTruthy();
    expect(root.getByTestId("artifact-edit-reset")).toBeTruthy();
    expect(root.queryByTestId("artifact-paint-tools")).toBeNull();

    fireEvent.click(root.getByTestId("artifact-mode-paint"));
    expect(canvas.getAttribute("data-mode")).toBe("paint");
    expect(root.queryByTestId("artifact-edit-tools")).toBeNull();
    expect(root.getByTestId("artifact-paint-tools")).toBeTruthy();
    expect(root.getByTestId("artifact-paint-brush").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(root.getByTestId("artifact-paint-erase"));
    expect(root.getByTestId("artifact-paint-erase").getAttribute("aria-pressed")).toBe("true");
    expect(root.getByTestId("artifact-paint-clear")).toBeTruthy();

    fireEvent.click(root.getByTestId("artifact-mode-browse"));
    expect(canvas.getAttribute("data-mode")).toBe("browse");
    expect(root.queryByTestId("artifact-edit-tools")).toBeNull();
    expect(root.queryByTestId("artifact-paint-tools")).toBeNull();
  });

  it("exposes fit / 100% / zoom menu controls with hover tips", () => {
    const { container } = render(<ImageCanvasPreview src="data:image/png;base64,aaaa" />);
    const root = within(container);
    expect(root.getByTestId("artifact-grid-toggle").getAttribute("data-tip")).toBe("Dot grid");
    expect(root.getByTestId("artifact-zoom-fit").getAttribute("data-tip")).toBe("Fit to view");
    expect(root.getByTestId("artifact-zoom-100").getAttribute("data-tip")).toBe("Actual size 100%");
    fireEvent.click(root.getByTestId("artifact-zoom"));
    const options = root.getAllByRole("option");
    expect(options.map((el) => el.textContent)).toEqual([
      "Fit to view",
      "25%",
      "50%",
      "100%",
      "150%",
      "200%",
      "300%",
    ]);
  });
});
