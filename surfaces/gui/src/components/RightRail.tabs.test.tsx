import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RightRail } from "./RightRail";
import { OPEN_ARTIFACT_EVENT } from "./Markdown";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

vi.mock("../api", async () => {
  const actual: any = await vi.importActual("../api");
  return {
    ...actual,
    getArtifacts: vi.fn().mockResolvedValue([
      { path: "a.png", name: "a.png", kind: "image", size: 10, modified_at: 1 },
      { path: "b.md", name: "b.md", kind: "markdown", size: 20, modified_at: 2 },
    ]),
    getRoots: vi.fn().mockResolvedValue([]),
    getJournalCases: vi.fn().mockResolvedValue([]),
    readArtifact: vi.fn().mockImplementation((_sid: string, path: string) => {
      if (path.endsWith(".png")) {
        return Promise.resolve({
          ok: true,
          path,
          kind: "image",
          data_url: "data:image/png;base64,aaaa",
        });
      }
      return Promise.resolve({ ok: true, path, kind: "markdown", content: "# hi" });
    }),
    revealArtifact: vi.fn().mockResolvedValue({ ok: true }),
  };
});

describe("RightRail multi-tab viewer", () => {
  it("opens a new-tab home with actions + artifacts via +", async () => {
    const { getByTestId } = render(
      <RightRail
        active
        sessionId="s1"
        refreshKey={0}
        toolNames={[]}
        todo={[]}
        running={false}
      />,
    );
    await act(async () => {});
    // Need at least one file tab so the viewer chrome (with +) is mounted.
    await act(async () => {
      window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path: "a.png" } }));
    });
    await act(async () => {});

    await act(async () => {
      getByTestId("artifact-tab-add").click();
    });

    expect(getByTestId("artifact-home-panel")).toBeTruthy();
    expect(getByTestId("artifact-home-action-browser").textContent).toMatch(/browser|浏览器/i);
    expect(getByTestId("artifact-home-list").textContent).toContain("a.png");
    expect(screen.getByTestId("artifact-panel-tab").textContent).toMatch(/new tab|新标签页/i);
  });

  it("opens multiple artifact tabs and switches between them", async () => {
    render(
      <RightRail
        active
        sessionId="s1"
        refreshKey={0}
        toolNames={[]}
        todo={[]}
        running={false}
      />,
    );
    await act(async () => {});

    await act(async () => {
      window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path: "a.png" } }));
    });
    await act(async () => {});

    let tabs = screen.getByTestId("artifact-tabs");
    expect(within(tabs).getByText("a.png")).toBeTruthy();
    expect(screen.getByTestId("artifact-image-canvas")).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path: "b.md" } }));
    });
    await act(async () => {});

    tabs = screen.getByTestId("artifact-tabs");
    expect(within(tabs).getByText("a.png")).toBeTruthy();
    expect(within(tabs).getByText("b.md")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "hi" })).toBeTruthy();
  });
});
