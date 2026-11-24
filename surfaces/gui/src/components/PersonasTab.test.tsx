// T3-12: in Settings ▸ Coworkers the name opens the coworker's page, the default coworker's too.
// Type filter lives in the page head (All / General / Engineering / Security).
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../api", () => ({
  getPersonasIndex: vi.fn(async () => ({
    internal: false,
    personas: [
      { id: "cowork", name: "OpenWorker", tagline: "The default", enabled: true, default: true, surfaced: true, group: "general" },
      { id: "code", name: "Code Coworker", tagline: "Builds features", enabled: true, default: false, surfaced: true, group: "engineering" },
      { id: "sec", name: "Security Coworker", tagline: "Finds risks", enabled: true, default: false, surfaced: true, group: "security" },
    ],
  })),
  getSessions: vi.fn(async () => []),
  getMachineSessionsList: vi.fn(async () => []),
  installPersona: vi.fn(),
  updatePersona: vi.fn(),
}));

import { PersonasTab } from "./PersonasTab";

afterEach(cleanup);

describe("PersonasTab", () => {
  it("opens a coworker's page from its name, the default one too (T3-12)", async () => {
    const open = vi.fn();
    render(<PersonasTab onOpenPersona={open} />);
    await waitFor(() => expect(screen.getByTestId("persona-open-cowork")).toBeTruthy());
    expect(screen.getByTestId("persona-default-tag")).toBeTruthy();
    // T3-15 (e): the default coworker is "Coworker (default)" here, not the backend's "OpenWorker"
    expect(screen.getByTestId("persona-open-cowork").textContent).toContain("Coworker (default)");
    expect(screen.getByTestId("persona-open-cowork").textContent).not.toContain("OpenWorker");
    expect(screen.getByTestId("persona-open-sec").textContent).toContain("Security Coworker");
    fireEvent.click(screen.getByTestId("persona-open-cowork"));
    expect(open).toHaveBeenCalledWith("cowork");
    fireEvent.click(screen.getByTestId("persona-open-sec"));
    expect(open).toHaveBeenLastCalledWith("sec");
    // the sliders button is still there for the others
    expect(screen.getByTestId("persona-configure-sec")).toBeTruthy();
  });

  it("filters by type from the head segment control", async () => {
    render(<PersonasTab onOpenPersona={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("persona-group-filter")).toBeTruthy());
    expect(screen.getByTestId("persona-open-cowork")).toBeTruthy();
    expect(screen.getByTestId("persona-open-code")).toBeTruthy();
    expect(screen.getByTestId("persona-open-sec")).toBeTruthy();

    fireEvent.click(screen.getByTestId("persona-filter-security"));
    expect(screen.queryByTestId("persona-open-cowork")).toBeNull();
    expect(screen.queryByTestId("persona-open-code")).toBeNull();
    expect(screen.getByTestId("persona-open-sec")).toBeTruthy();

    fireEvent.click(screen.getByTestId("persona-filter-engineering"));
    expect(screen.getByTestId("persona-open-code")).toBeTruthy();
    expect(screen.queryByTestId("persona-open-sec")).toBeNull();

    fireEvent.click(screen.getByTestId("persona-filter-all"));
    expect(screen.getByTestId("persona-open-cowork")).toBeTruthy();
    expect(screen.getByTestId("persona-open-code")).toBeTruthy();
    expect(screen.getByTestId("persona-open-sec")).toBeTruthy();
  });
});
