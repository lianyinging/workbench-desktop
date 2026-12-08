import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { addModel, getSettings, probeProviderModel, removeModel, setDefaultModel } from "../api";
import { isImageGenModel } from "../modelKinds";
import { SelectMenu } from "./SelectMenu";

// Cloud-account providers dispatch by a family segment baked into the model id
// (`bedrock:claude/…`, `vertex:openweight/…`). The add-model row shows a dropdown so
// users pick the family instead of memorizing the prefix; curated matrix ids already
// carry theirs.
const MODEL_FAMILIES: Record<string, { value: string; label: string }[]> = {
  bedrock: [
    { value: "claude", label: "Claude family" },
    { value: "other", label: "Other models" },
  ],
  vertex: [
    { value: "gemini", label: "Gemini family" },
    { value: "claude", label: "Claude family" },
    { value: "openweight", label: "Open-weight" },
  ],
};

type ProbeState = { status: "idle" | "testing" | "ok" | "error"; error?: string };

const BTN_BORDERED_SM =
  "rounded-lg border border-line bg-panel px-3 py-1.5 text-ui text-ink hover:bg-chrome disabled:opacity-50";

function provOfId(id: string, knownProviders: string[]) {
  const i = id.indexOf(":");
  return i > 0 && knownProviders.includes(id.slice(0, i)) ? id.slice(0, i) : "openai";
}

function prefixModel(provider: string, knownProviders: string[], m: string) {
  return provider === "openai" || provOfId(m, knownProviders) !== "openai" ? m : `${provider}:${m}`;
}

/** Modal after "Fetch model list": search, tick candidates, then Add. */
export function FetchedModelPicker({
  provider,
  knownProviders,
  fetched,
  curated,
  onChanged,
  onClose,
}: {
  provider: string;
  knownProviders: string[];
  fetched: string[];
  curated: string[];
  onChanged: (next?: { models: string[]; model: string }) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");

  const candidates = fetched
    .map((m) => prefixModel(provider, knownProviders, m))
    .filter((id, i, a) => a.indexOf(id) === i && !curated.includes(id));

  const bare = (id: string) => (id.startsWith(`${provider}:`) ? id.slice(provider.length + 1) : id);
  const q = query.trim().toLowerCase();
  const visible = q
    ? candidates.filter((id) => bare(id).toLowerCase().includes(q) || id.toLowerCase().includes(q))
    : candidates;

  useEffect(() => {
    setPicked(new Set());
    setDraftQuery("");
    setQuery("");
  }, [fetched, provider]);

  useEffect(() => {
    if (!candidates.length) onClose();
  }, [candidates.length, onClose]);

  if (!candidates.length) return null;

  const toggle = (id: string, on: boolean) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const allVisiblePicked = visible.length > 0 && visible.every((id) => picked.has(id));
  const toggleVisible = (on: boolean) => {
    setPicked((prev) => {
      const next = new Set(prev);
      for (const id of visible) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const runSearch = () => setQuery(draftQuery.trim());
  const clearSearch = () => {
    setDraftQuery("");
    setQuery("");
  };
  const addSelected = async () => {
    if (!picked.size) return;
    setAdding(true);
    let last = { models: curated, model: "" };
    for (const id of picked) {
      const res = await addModel(id);
      if (res.ok) last = { models: res.models, model: res.model };
    }
    onChanged(last);
    setPicked(new Set());
    setAdding(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/30 grid place-items-center p-4"
      data-testid="fetched-model-picker"
      onClick={onClose}
    >
      <div
        className="mlist-fetch-modal w-[720px] max-w-[94vw] max-h-[90vh] flex flex-col rounded-xl bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("manage.fetched_pick_title")}
      >
        <div className="mlist-fetch-modal-head">
          <div className="mlist-fetch-modal-title-row">
            <h3 className="text-heading font-semibold">{t("manage.fetched_pick_title")}</h3>
            <span className="mlist-fetch-count" data-testid="fetched-count">
              {t("manage.fetched_count_short", { count: candidates.length })}
            </span>
          </div>
          <p className="text-meta text-muted mt-1">{t("manage.fetched_pick_help")}</p>
        </div>

        <div className="mlist-fetch-search">
          <input
            type="search"
            className="mlist-fetch-search-input"
            placeholder={t("manage.fetched_search_placeholder")}
            value={draftQuery}
            spellCheck={false}
            autoComplete="off"
            data-testid="fetched-search-input"
            onChange={(e) => setDraftQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                runSearch();
              }
            }}
          />
          <button
            type="button"
            className={BTN_BORDERED_SM}
            data-testid="fetched-search-btn"
            onClick={runSearch}
          >
            {t("manage.fetched_search_btn")}
          </button>
          {query ? (
            <button
              type="button"
              className="mlist-fetch-link"
              data-testid="fetched-search-clear"
              onClick={clearSearch}
            >
              {t("manage.fetched_search_clear")}
            </button>
          ) : null}
        </div>

        <div className="mlist-fetch-toolbar">
          <label className="mlist-fetch-select-all">
            <input
              type="checkbox"
              checked={allVisiblePicked}
              disabled={!visible.length}
              data-testid="fetched-select-all"
              onChange={() => toggleVisible(!allVisiblePicked)}
            />
            <span>
              {q
                ? t("manage.fetched_select_visible", { count: visible.length })
                : t("manage.fetched_select_all", { count: visible.length })}
            </span>
          </label>
          <span className="text-meta text-muted" data-testid="fetched-picked-count">
            {t("manage.fetched_picked", { count: picked.size })}
          </span>
        </div>

        <div className="mlist-fetch-list" data-testid="fetched-model-list">
          {visible.map((id) => {
            const on = picked.has(id);
            return (
              <div
                className={"mlist-fetch-cell" + (on ? " on" : "")}
                key={id}
                onClick={() => toggle(id, !on)}
              >
                <input
                  type="checkbox"
                  checked={on}
                  tabIndex={-1}
                  readOnly
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggle(id, !on)}
                />
                <span className="mlist-fetch-cell-name">{bare(id)}</span>
              </div>
            );
          })}
          {visible.length === 0 && (
            <div className="mlist-fetch-empty" data-testid="fetched-search-empty">
              {t("manage.fetched_search_empty")}
            </div>
          )}
        </div>

        <div className="mlist-fetch-modal-foot">
          <button type="button" className={BTN_BORDERED_SM} onClick={onClose} data-testid="fetched-cancel">
            {t("manage.fetched_cancel")}
          </button>
          <button
            type="button"
            className="btn-primary sm"
            data-testid="fetched-add-selected"
            disabled={adding || picked.size === 0}
            onClick={() => void addSelected()}
          >
            {adding ? t("manage.fetched_adding") : t("manage.fetched_add_selected", { count: picked.size })}
          </button>
        </div>
      </div>
    </div>
  );
}

// One provider's models as a checklist: tick = shown in the composer's model picker (the
// curated list), the black "default" badge marks the model new sessions use, and hovering any
// other row reveals "Make default". A free-type row below adds models by hand, so brand-new
// releases work without an app update. Shared by Onboarding and Manage → Configure Models.
export function ModelChecklist({
  provider,
  knownProviders,
  suggested,
  curated,
  defaultModel,
  imageModel = "",
  labels,
  onChanged,
  onImageModel,
  probeFields,
  curatedOnly = false,
}: {
  provider: string; // decides the id prefix; OpenAI models stay bare
  knownProviders: string[]; // all provider names, to parse prefixes in curated ids
  suggested: string[]; // bare model names suggested by the provider
  curated: string[]; // the full curated list (all providers, full ids)
  defaultModel: string;
  /** Full id used by generate_image (optional). */
  imageModel?: string;
  labels?: Record<string, string>; // curated display names (full id → label); raw id when absent
  onChanged: (next?: { models: string[]; model: string }) => void;
  /** Pin an image-gen model for generate_image. */
  onImageModel?: (id: string) => void | Promise<void>;
  /** Optional live form fields so probe can use an unsaved key. */
  probeFields?: Record<string, string>;
  /** When true, only show models already in the curated picker (pull-then-add flow). */
  curatedOnly?: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const families = MODEL_FAMILIES[provider];
  const [family, setFamily] = useState(families?.[0]?.value || "");
  const [probes, setProbes] = useState<Record<string, ProbeState>>({});

  const provOf = (id: string) => provOfId(id, knownProviders);
  const prefixed = (m: string) => prefixModel(provider, knownProviders, m);
  const bare = (id: string) => (id.startsWith(`${provider}:`) ? id.slice(provider.length + 1) : id);

  const rows = (
    curatedOnly
      ? curated.filter((id) => provOf(id) === provider)
      : [
          ...suggested.map(prefixed),
          ...curated.filter((id) => provOf(id) === provider),
        ]
  ).filter((id, i, a) => a.indexOf(id) === i);

  const checked = (id: string) => curated.includes(id);
  const refresh = async () => {
    const s = await getSettings();
    onChanged({ models: s.models, model: s.model });
  };

  const tick = async (id: string, on: boolean) => {
    const res = on ? await addModel(id) : await removeModel(id);
    if (res.ok) onChanged({ models: res.models, model: res.model });
  };
  const makeDefault = async (id: string) => {
    if (!checked(id)) await addModel(id); // defaulting an unticked row ticks it too
    await setDefaultModel(id);
    await refresh();
  };
  const add = async () => {
    let typed = draft.trim();
    if (!typed) return;
    // Fold the family choice into the id unless the user already typed one.
    if (families && !families.some((f) => typed.startsWith(`${f.value}/`))) {
      typed = `${family}/${typed}`;
    }
    const res = await addModel(prefixed(typed));
    if (res.ok) {
      setDraft("");
      onChanged({ models: res.models, model: res.model });
    }
  };

  const probe = async (id: string) => {
    setProbes((prev) => ({ ...prev, [id]: { status: "testing" } }));
    try {
      const res = await probeProviderModel(provider, id, probeFields);
      setProbes((prev) => ({
        ...prev,
        [id]: res.ok ? { status: "ok" } : { status: "error", error: res.error || t("models.probe_failed") },
      }));
    } catch {
      setProbes((prev) => ({
        ...prev,
        [id]: { status: "error", error: t("models.probe_failed") },
      }));
    }
  };

  return (
    <div className="mlist">
      {rows.map((id) => {
        const isDefault = id === defaultModel;
        const isImage = isImageGenModel(id);
        const isImageActive = isImage && id === imageModel;
        const probeState = probes[id] || { status: "idle" as const };
        return (
          <div className={"mlist-row" + (checked(id) ? "" : " off")} key={id}>
            <label className="mlist-main">
              <input
                type="checkbox"
                checked={checked(id)}
                disabled={isDefault}
                title={isDefault ? t("models.default_locked") : undefined}
                onChange={(e) => tick(id, e.target.checked)}
              />
              <span className="mlist-name" title={id}>
                {labels?.[id] || bare(id)}
              </span>
              {isDefault && !isImage && (
                <span className="mlist-default">{t("models.default_badge")}</span>
              )}
              {isImage && (
                <span className={"mlist-image-tag" + (isImageActive ? " on" : "")}>
                  {t("models.image_badge")}
                </span>
              )}
              {isImageActive && (
                <span className="mlist-default">{t("models.default_badge")}</span>
              )}
            </label>
            <div className="mlist-actions">
              {!isDefault && !isImage && (
                <button type="button" className="mlist-make" onClick={() => makeDefault(id)}>
                  {t("models.make_default")}
                </button>
              )}
              {isImage && onImageModel && !isImageActive && (
                <button
                  type="button"
                  className="mlist-make"
                  data-testid={`mlist-image-${id}`}
                  onClick={() => void onImageModel(id)}
                >
                  {t("models.make_image")}
                </button>
              )}
              {!isImage && (
                <>
                  <span
                    className={
                      "mlist-probe-status" +
                      (probeState.status === "ok" ? " ok" : "") +
                      (probeState.status === "error" ? " err" : "") +
                      (probeState.status === "testing" ? " busy" : "")
                    }
                    title={probeState.error || undefined}
                    data-testid={`mlist-probe-status-${id}`}
                  >
                    {probeState.status === "testing"
                      ? t("models.probe_testing")
                      : probeState.status === "ok"
                        ? t("models.probe_ok")
                        : probeState.status === "error"
                          ? t("models.probe_bad")
                          : t("models.probe_idle")}
                  </span>
                  <button
                    type="button"
                    className="mlist-probe"
                    data-testid={`mlist-probe-${id}`}
                    disabled={probeState.status === "testing"}
                    onClick={() => void probe(id)}
                  >
                    {t("models.probe_btn")}
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
      <div className="mlist-add">
        {families && (
          <SelectMenu
            className="mlist-family"
            testId="mlist-family"
            ariaLabel="Model family"
            value={family}
            options={families.map((f) => ({ value: f.value, label: f.label }))}
            onChange={setFamily}
          />
        )}
        <input
          placeholder={t("models.add_placeholder")}
          value={draft}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button className="btn-primary sm" onClick={add} disabled={!draft.trim()}>
          {t("models.add_btn")}
        </button>
      </div>
    </div>
  );
}
