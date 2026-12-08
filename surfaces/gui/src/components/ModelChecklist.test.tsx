// Add-model family dropdown for the cloud-account providers: the family choice folds
// into the model id (`bedrock:claude/…`, `vertex:openweight/…`); plain providers keep
// the bare add-model row.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FetchedModelPicker, ModelChecklist } from "./ModelChecklist";

vi.mock("../api", () => ({
  addModel: vi.fn(async (id: string) => ({ ok: true, models: [id], model: id })),
  removeModel: vi.fn(async () => ({ ok: true, models: [], model: "" })),
  setDefaultModel: vi.fn(async () => ({ ok: true })),
  getSettings: vi.fn(async () => ({ models: [], model: "" })),
  probeProviderModel: vi.fn(async () => ({ ok: true, model: "x" })),
}));

import { addModel } from "../api";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const KNOWN = ["openai", "anthropic", "bedrock", "vertex", "openrouter"];

function renderList(provider: string) {
  return render(
    <ModelChecklist
      provider={provider}
      knownProviders={KNOWN}
      suggested={[]}
      curated={[]}
      defaultModel=""
      onChanged={() => {}}
    />,
  );
}

function addTyped(id: string) {
  fireEvent.change(screen.getByPlaceholderText("Add another model…"), {
    target: { value: id },
  });
  fireEvent.click(screen.getByText("Add"));
}

describe("ModelChecklist add-model family dropdown", () => {
  it("folds the selected vertex family into the id", async () => {
    renderList("vertex");
    fireEvent.click(screen.getByTestId("mlist-family"));
    fireEvent.click(document.querySelector('[role="option"][data-value="openweight"]')!);
    addTyped("meta/llama-4-maverick-17b-128e-instruct-maas");
    expect(addModel).toHaveBeenCalledWith(
      "vertex:openweight/meta/llama-4-maverick-17b-128e-instruct-maas",
    );
  });

  it("defaults bedrock to the Claude family and keeps a typed family verbatim", async () => {
    renderList("bedrock");
    addTyped("anthropic.claude-sonnet-4-6-v1:0");
    expect(addModel).toHaveBeenCalledWith(
      "bedrock:claude/anthropic.claude-sonnet-4-6-v1:0",
    );
    addTyped("other/amazon.nova-2-pro-v1:0");
    expect(addModel).toHaveBeenLastCalledWith("bedrock:other/amazon.nova-2-pro-v1:0");
  });

  it("shows no family dropdown for plain providers", async () => {
    renderList("openrouter");
    expect(screen.queryByTestId("mlist-family")).toBeNull();
    addTyped("z-ai/glm-5.2");
    expect(addModel).toHaveBeenCalledWith("openrouter:z-ai/glm-5.2");
  });
});

describe("FetchedModelPicker selective add", () => {
  it("adds only ticked catalog ids and skips ones already curated", async () => {
    const onChanged = vi.fn();
    render(
      <FetchedModelPicker
        provider="qwen"
        knownProviders={KNOWN}
        fetched={["qwen3-max", "qwen3-coder-plus", "qwen3.8-omni-flash"]}
        curated={["qwen:qwen3-max"]}
        onChanged={onChanged}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByText("qwen3-max")).toBeNull();
    fireEvent.click(screen.getByText("qwen3-coder-plus"));
    fireEvent.click(screen.getByTestId("fetched-add-selected"));
    expect(addModel).toHaveBeenCalledWith("qwen:qwen3-coder-plus");
    expect(addModel).not.toHaveBeenCalledWith("qwen:qwen3-max");
    expect(addModel).not.toHaveBeenCalledWith("qwen:qwen3.8-omni-flash");
  });

  it("filters the list when Search is clicked", () => {
    render(
      <FetchedModelPicker
        provider="qwen"
        knownProviders={KNOWN}
        fetched={["qwen3-max", "qwen3-coder-plus", "qwen3.8-omni-flash"]}
        curated={[]}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.change(screen.getByTestId("fetched-search-input"), { target: { value: "coder" } });
    fireEvent.click(screen.getByTestId("fetched-search-btn"));
    expect(screen.getByText("qwen3-coder-plus")).toBeTruthy();
    expect(screen.queryByText("qwen3-max")).toBeNull();
    expect(screen.queryByText("qwen3.8-omni-flash")).toBeNull();
  });

  it("selects all visible results", async () => {
    render(
      <FetchedModelPicker
        provider="qwen"
        knownProviders={KNOWN}
        fetched={["qwen3-max", "qwen3-coder-plus"]}
        curated={[]}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId("fetched-select-all"));
    expect((screen.getByTestId("fetched-add-selected") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("fetched-add-selected"));
    await waitFor(() => expect(addModel).toHaveBeenCalledTimes(2));
    expect(addModel).toHaveBeenCalledWith("qwen:qwen3-max");
    expect(addModel).toHaveBeenCalledWith("qwen:qwen3-coder-plus");
  });
});
