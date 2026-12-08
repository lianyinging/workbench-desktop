import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Composer } from "./Composer";

const FILES = {
  ok: true,
  files: [
    {
      name: "102.pdf",
      path: "102.pdf",
      abs_path: "/Users/me/ws/102.pdf",
      dir: false,
      root: "/Users/me/ws",
      modified_at: 1,
    },
    {
      name: "docs",
      path: "docs",
      abs_path: "/Users/me/ws/docs",
      dir: true,
      root: "/Users/me/ws",
      modified_at: 2,
    },
  ],
};

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/files/suggest")) {
        return { ok: true, json: async () => FILES } as Response;
      }
      if (url.includes("/skills")) {
        return { ok: true, json: async () => ({ skills: [] }) } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    }),
  );
}

const props = (extra: Partial<Parameters<typeof Composer>[0]> = {}) => ({
  mode: "interactive",
  model: "gpt-5.6-sol",
  running: false,
  connected: true,
  sessionId: "s1",
  onSend: vi.fn(),
  onInterrupt: vi.fn(),
  onModeChange: vi.fn(),
  onModelChange: vi.fn(),
  ...extra,
});

const box = () => screen.getByRole("textbox");

/** Contenteditable draft: set plain text + caret (default: end) via editor bridge. */
function setDraft(value: string, caret?: number) {
  const el = box();
  el.focus();
  act(() => {
    el.dispatchEvent(
      new CustomEvent("composer-set-draft", {
        detail: { text: value, caret },
        bubbles: true,
      }),
    );
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Composer @ file picker", () => {
  it("opens on trailing @ and lists workspace files", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("@");
    await screen.findByTestId("file-at-popup");
    expect(await screen.findByText("102.pdf")).toBeTruthy();
    expect(screen.getByText("docs")).toBeTruthy();
  });

  it("inserts an inline @ chip and path-only file attachment", async () => {
    stubFetch();
    const p = props();
    render(<Composer {...p} />);
    setDraft("see @");
    await screen.findByTestId("file-at-popup");
    const row = await waitFor(() => {
      const el = screen.getByTestId("file-at-popup").querySelector('[role="option"]');
      if (!el) throw new Error("no option yet");
      return el as HTMLButtonElement;
    });
    expect(row.textContent || "").toContain("102.pdf");
    fireEvent.mouseDown(row);
    fireEvent.click(row);
    await waitFor(() => {
      expect(box().querySelector(".composer-mention-chip")).toBeTruthy();
      expect(box().textContent || "").toContain("102.pdf");
    });
    // Picker must close after a successful pick (not linger over the chip).
    await waitFor(() => {
      expect(screen.queryByTestId("file-at-popup")).toBeNull();
    });
    // flowgame: trailing space after chip so caret is not stuck under the pill / at EOL.
    await waitFor(() => {
      const el = box();
      const chip = el.querySelector(".composer-mention-chip");
      expect(chip?.nextSibling?.nodeType).toBe(Node.TEXT_NODE);
      expect((chip?.nextSibling?.textContent || "").startsWith(" ")).toBe(true);
      const sel = window.getSelection();
      expect(sel?.focusNode?.nodeType).toBe(Node.TEXT_NODE);
      expect(sel?.focusNode).toBe(chip?.nextSibling);
      expect(sel?.focusOffset).toBe(1);
    });
    fireEvent.keyDown(box(), { key: "Enter" });
    const onSend = p.onSend as ReturnType<typeof vi.fn>;
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    const [body, attachments] = onSend.mock.calls[0];
    expect(String(body)).toContain("@102.pdf");
    expect(attachments?.[0]?.name).toBe("102.pdf");
    expect(attachments?.[0]?.kind).toBe("file");
    expect(attachments?.[0]?.path).toBe("/Users/me/ws/102.pdf");
  });

  it("keeps caret after the chip when picking mid-line (not EOL)", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    // Caret sits right after `@` so query is empty; trailing " 后置" is preserved by pickAtFile.
    const before = "前置 @";
    const text = "前置 @ 后置";
    setDraft(text, before.length);
    await screen.findByTestId("file-at-popup");
    const row = await waitFor(() => {
      const opt = screen.getByTestId("file-at-popup").querySelector('[role="option"]');
      if (!opt) throw new Error("no option");
      return opt as HTMLButtonElement;
    });
    fireEvent.mouseDown(row);
    fireEvent.click(row);
    const el = box();
    await waitFor(() => {
      expect(el.querySelector(".composer-mention-chip")).toBeTruthy();
      expect(screen.queryByTestId("file-at-popup")).toBeNull();
    });
    expect(el.querySelector(".composer-mention-chip")?.getAttribute("data-mention-name")).toBe(
      "102.pdf",
    );
    const trailing = Array.from(el.childNodes).find(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent || "").includes("后置"),
    );
    expect(trailing?.textContent || "").toContain("后置");
    await waitFor(() => {
      const sel = window.getSelection();
      const node = sel?.focusNode;
      expect(node).toBeTruthy();
      // Caret must be before trailing "后置", not at absolute EOL.
      if (node?.nodeType === Node.TEXT_NODE && (node.textContent || "").includes("后置")) {
        const t = node.textContent || "";
        expect(sel!.focusOffset).toBeLessThan(t.length);
        expect(t.slice(sel!.focusOffset)).toContain("后置");
      } else if (node === el) {
        expect(sel!.focusOffset).toBeLessThan(el.childNodes.length);
      } else {
        // Sitting just after the chip (before the trailing text node) is correct.
        expect(trailing).toBeTruthy();
      }
    });
  });

  it("does not open for email-like tokens", () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("a@b");
    expect(screen.queryByTestId("file-at-popup")).toBeNull();
  });

  it("opens after CJK without a space before @", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("测试@");
    await screen.findByTestId("file-at-popup");
    expect(await screen.findByText("102.pdf")).toBeTruthy();
  });

  it("keeps slash skill popup working on contenteditable draft", async () => {
    stubFetch();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/skills")) {
          return {
            ok: true,
            json: async () => ({
              skills: [{ name: "brief", description: "Write a brief", scope: "user", enabled: true }],
            }),
          } as Response;
        }
        return { ok: true, json: async () => ({}) } as Response;
      }),
    );
    render(<Composer {...props()} />);
    setDraft("/");
    expect(await screen.findByText("/brief")).toBeTruthy();
  });
});
