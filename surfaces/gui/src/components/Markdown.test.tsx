import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  Markdown,
  OPEN_ARTIFACT_EVENT,
  OPEN_BOARD_EVENT,
  clearImagePreviewCache,
  setArtifactPathHints,
  setArtifactPreviewSession,
} from "./Markdown";
import { readArtifact } from "../api";

vi.mock("../api", async () => {
  const actual: any = await vi.importActual("../api");
  return {
    ...actual,
    readArtifact: vi.fn(),
    revealArtifact: vi.fn().mockResolvedValue({ ok: true }),
  };
});

afterEach(() => {
  cleanup();
  setArtifactPathHints([]);
  clearImagePreviewCache();
  vi.mocked(readArtifact).mockReset();
});

// §34 (UX-016): [Title](artifact:path) renders as a chip that opens the artifact viewer via
// a window event; ordinary links keep the open-externally treatment.
describe("Markdown artifact links", () => {
  it("renders an artifact: link as a chip and dispatches the open event with the path", () => {
    const seen: string[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail.path);
    window.addEventListener(OPEN_ARTIFACT_EVENT, listener);

    render(<Markdown text="Done — [Semiconductor dashboard](artifact:reports/semi.html)" />);
    const chip = screen.getByTestId("artifact-chip");
    expect(chip.textContent).toContain("Semiconductor dashboard");
    fireEvent.click(chip);
    expect(seen).toEqual(["reports/semi.html"]);

    window.removeEventListener(OPEN_ARTIFACT_EVENT, listener);
  });

  it("ordinary links stay external and never become chips", () => {
    const { container } = render(<Markdown text="see [the docs](https://example.com)" />);
    expect(screen.queryByTestId("artifact-chip")).toBeNull();
    const a = container.querySelector("a")!;
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("href")).toBe("https://example.com");
  });

  it("chip title falls back to the filename when the link text is empty", () => {
    vi.spyOn(window, "dispatchEvent");
    render(<Markdown text="[](artifact:out/report.pdf)" />);
    expect(screen.getByTestId("artifact-chip").textContent).toContain("report.pdf");
  });

  it("shows the abs path in the shared chip tip (not native title)", () => {
    setArtifactPathHints([
      { path: "out/report.pdf", name: "report.pdf", abs_path: "/Users/me/ws/out/report.pdf" },
    ]);
    render(<Markdown text="[](artifact:out/report.pdf)" />);
    const chip = screen.getByTestId("artifact-chip");
    expect(chip.getAttribute("title")).toBeNull();
    expect(chip.querySelector(".chip-path-tip")?.textContent).toBe("/Users/me/ws/out/report.pdf");
  });

  it("dispatches a decoded Unicode filename", () => {
    const seen: string[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail.path);
    window.addEventListener(OPEN_ARTIFACT_EVENT, listener);

    render(<Markdown text="[News](artifact:%E6%96%B0%E9%97%BB%E6%91%98%E8%A6%81.md)" />);
    fireEvent.click(screen.getByTestId("artifact-chip"));
    expect(seen).toEqual(["新闻摘要.md"]);

    window.removeEventListener(OPEN_ARTIFACT_EVENT, listener);
  });

  // Seventeenth pass: the lead's one-time board mention — [Board · 5 items](board:)
  // renders as an inline pill that opens the drawer on its Board section.
  it("renders a board: link as a pill and dispatches the open-board event", () => {
    let fired = 0;
    const listener = () => fired++;
    window.addEventListener(OPEN_BOARD_EVENT, listener);

    render(<Markdown text="Plan approved — [Board · 5 items](board:) if you want to watch." />);
    const chip = screen.getByTestId("board-chip");
    expect(chip.textContent).toContain("Board · 5 items");
    fireEvent.click(chip);
    expect(fired).toBe(1);

    window.removeEventListener(OPEN_BOARD_EVENT, listener);
  });

  it("turns inline absolute path code into a file pill", () => {
    const seen: string[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail.path);
    window.addEventListener(OPEN_ARTIFACT_EVENT, listener);

    const abs = "/Users/me/Desktop/workbench/泡泡玛特_行情报告.html";
    render(<Markdown text={`已复制到 \`${abs}\` （23,029 字节）`} />);
    const chip = screen.getByTestId("artifact-chip");
    expect(chip.textContent).toContain("泡泡玛特_行情报告.html");
    expect(chip.getAttribute("title")).toBeNull();
    expect(chip.querySelector(".chip-path-tip")?.textContent).toBe(abs);
    fireEvent.click(chip);
    expect(seen).toEqual([abs]);

    window.removeEventListener(OPEN_ARTIFACT_EVENT, listener);
  });

  it("maps inline abs path code to the session-relative artifact path when known", () => {
    setArtifactPathHints([
      {
        path: "reports/pop.html",
        name: "泡泡玛特_行情报告.html",
        abs_path: "/Users/me/ws/reports/pop.html",
      },
    ]);
    const seen: string[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail.path);
    window.addEventListener(OPEN_ARTIFACT_EVENT, listener);

    render(<Markdown text="见 `/Users/me/ws/reports/pop.html`" />);
    fireEvent.click(screen.getByTestId("artifact-chip"));
    expect(seen).toEqual(["reports/pop.html"]);

    window.removeEventListener(OPEN_ARTIFACT_EVENT, listener);
  });

  it("does not pill ordinary inline code", () => {
    render(<Markdown text="run `npm test` then done" />);
    expect(screen.queryByTestId("artifact-chip")).toBeNull();
  });

  it("image artifact chips show an inline thumbnail + name (no path tip)", () => {
    setArtifactPathHints([
      {
        path: "out/shot.png",
        name: "shot.png",
        abs_path: "/Users/me/ws/out/shot.png",
      },
    ]);
    render(<Markdown text="看图 [封面](artifact:out/shot.png)" />);
    const chip = screen.getByTestId("artifact-chip");
    expect(chip.className).toContain("art-image-card");
    expect(chip.querySelector(".chip-path-tip")).toBeNull();
    expect(chip.querySelector(".art-chip-name")?.textContent).toBe("封面");
    const preview = chip.querySelector(".art-image-thumb img") as HTMLImageElement | null;
    expect(preview).toBeTruthy();
    expect(preview!.getAttribute("src")).toContain("shot.png");
  });

  it("image artifact chips open a context menu on right-click", () => {
    setArtifactPathHints([
      {
        path: "out/shot.png",
        name: "shot.png",
        abs_path: "/Users/me/ws/out/shot.png",
      },
    ]);
    render(<Markdown text="[封面](artifact:out/shot.png)" />);
    fireEvent.contextMenu(screen.getByTestId("artifact-chip"));
    const menu = screen.getByTestId("artifact-image-menu");
    expect(menu.textContent).toContain("Open folder");
    expect(menu.textContent).toContain("Add to chat");
    expect(menu.textContent).toContain("Copy path");
    expect(menu.textContent).toContain("Save as");
  });

  it("remounted image chips reuse cached preview without refetching", async () => {
    setArtifactPreviewSession("s1");
    setArtifactPathHints([], "s1");
    const dataUrl = "data:image/png;base64,aaaa";
    vi.mocked(readArtifact).mockResolvedValue({
      ok: true,
      path: "out/dog.png",
      kind: "image",
      data_url: dataUrl,
    } as any);

    const { unmount } = render(<Markdown text="[狗](artifact:out/dog.png)" />);
    await act(async () => {});
    expect(screen.getByTestId("artifact-chip").querySelector("img")?.getAttribute("src")).toBe(
      dataUrl,
    );
    expect(readArtifact).toHaveBeenCalledTimes(1);
    unmount();

    render(<Markdown text="[狗](artifact:out/dog.png)" />);
    const img = screen.getByTestId("artifact-chip").querySelector("img");
    expect(img?.getAttribute("src")).toBe(dataUrl);
    await act(async () => {});
    expect(readArtifact).toHaveBeenCalledTimes(1);
  });
});
