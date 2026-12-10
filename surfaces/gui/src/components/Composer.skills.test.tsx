// SKILLS-SPEC §4.6 GUI — the composer's "/" force-run popup: opens only for a leading
// slash, lists only the session's effective (enabled) menu, filters while typing, and the
// picked skill rides onSend as its own field — never as message text.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Composer } from "./Composer";

const MENU = {
  skills: [
    { name: "weekly-report", description: "Monday status report", scope: "global", enabled: true },
    { name: "greet", description: "says hello", scope: "project", enabled: true },
    { name: "muted-one", description: "muted here", scope: "global", enabled: false },
  ],
};

function stubFetch() {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: (init?.method || "GET").toUpperCase() });
      if (url.includes("/skills")) return { ok: true, json: async () => MENU } as Response;
      return { ok: true, json: async () => ({}) } as Response;
    }),
  );
  return calls;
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

/** Contenteditable draft: set plain text + caret at end via editor bridge. */
function setDraft(value: string) {
  const el = box();
  el.focus();
  act(() => {
    el.dispatchEvent(
      new CustomEvent("composer-set-draft", { detail: { text: value }, bubbles: true }),
    );
  });
}

function draftText() {
  return box().textContent || "";
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Composer / skills popup", () => {
  it("does not send when Enter confirms IME composition", async () => {
    stubFetch();
    const p = props();
    render(<Composer {...p} />);
    setDraft("你好");

    fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
    expect(p.onSend).not.toHaveBeenCalled();
    expect(draftText()).toBe("你好");

    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith("你好", [], undefined));
  });

  it("does not send for WebKit's legacy IME key code", () => {
    stubFetch();
    const p = props();
    render(<Composer {...p} />);
    setDraft("你好");

    fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
    expect(p.onSend).not.toHaveBeenCalled();
    expect(draftText()).toBe("你好");
  });

  it("opens on a leading '/' and lists only enabled skills from the effective menu", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("/");
    await screen.findByTestId("skill-popup");
    expect(await screen.findByText("weekly-report")).toBeTruthy();
    expect(screen.getByText("greet")).toBeTruthy();
    expect(screen.getByText("Monday status report")).toBeTruthy();
    expect(screen.queryByText("muted-one")).toBeNull(); // muted → not offered
    expect(screen.getByText(/技能 2|Skills 2/)).toBeTruthy();
  });

  it("filters as you type", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("/");
    await screen.findByText("weekly-report");
    setDraft("/wee");
    expect(screen.getByText("weekly-report")).toBeTruthy();
    expect(screen.queryByText("greet")).toBeNull();
  });

  it("does NOT open for a mid-text slash", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("rate 5/10 please");
    expect(screen.queryByTestId("skill-popup")).toBeNull();
  });

  it("selecting lands a skill chip; the send strips the prefix and carries the skill field", async () => {
    stubFetch();
    const p = props();
    render(<Composer {...p} />);
    setDraft("/gr");
    fireEvent.click(await screen.findByRole("option", { name: /greet/ }));
    const chip = box().querySelector(".composer-skill-chip");
    expect(chip?.getAttribute("data-skill-name")).toBe("greet");
    setDraft("/greet say hi to the team");
    expect(box().querySelector(".composer-skill-chip")?.getAttribute("data-skill-name")).toBe(
      "greet",
    );
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(p.onSend).toHaveBeenCalled());
    expect(p.onSend).toHaveBeenCalledWith("say hi to the team", [], "greet");
  });

  it("a skill-only send works and Enter inside the popup never sends the query text", async () => {
    stubFetch();
    const p = props();
    render(<Composer {...p} />);
    setDraft("/wee");
    await screen.findByText("weekly-report");
    fireEvent.keyDown(box(), { key: "Enter" }); // selects, does not send
    expect(p.onSend).not.toHaveBeenCalled();
    expect(box().querySelector(".composer-skill-chip")?.getAttribute("data-skill-name")).toBe(
      "weekly-report",
    );
    fireEvent.keyDown(box(), { key: "Enter" }); // now sends, skill-only
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith("", [], "weekly-report"));
  });

  it("editing the /name prefix away un-picks the skill", async () => {
    stubFetch();
    const p = props();
    render(<Composer {...p} />);
    setDraft("/gr");
    fireEvent.click(await screen.findByRole("option", { name: /greet/ }));
    setDraft("hello plain"); // prefix gone
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() => expect(p.onSend).toHaveBeenCalledWith("hello plain", [], undefined));
  });

  it("Escape closes the popup and no popup ever opens without a sessionId", async () => {
    stubFetch();
    render(<Composer {...props()} />);
    setDraft("/gr");
    await screen.findByTestId("skill-popup");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByTestId("skill-popup")).toBeNull();
    cleanup();
    stubFetch();
    render(<Composer {...props({ sessionId: undefined })} />);
    setDraft("/");
    expect(screen.queryByTestId("skill-popup")).toBeNull();
  });
});

describe("Composer — the doorway prefill (SKILLS-SPEC §5.2)", () => {
  it("a prefill arriving together with a session switch survives the draft clear", async () => {
    stubFetch();
    const { rerender } = render(<Composer {...props({ resetKey: "s1" })} />);
    // The doorway does both in one render: new session (resetKey) + prefill. The clear
    // effect must run BEFORE the prefill effect or the prefill is wiped (regression).
    rerender(
      <Composer
        {...props({
          resetKey: "s2",
          prefill: { text: "Build a new skill for me: release procedure", nonce: 1 },
        })}
      />,
    );
    await waitFor(() => {
      expect(draftText()).toBe("Build a new skill for me: release procedure");
    });
  });
});
