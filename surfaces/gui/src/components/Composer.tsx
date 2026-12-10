import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getI18n, useTranslation } from "react-i18next";
import type { Attachment, SessionUsage } from "../types";
import {
  attachmentFromFile,
  attachmentFromImagePath,
  fileAbsPath,
  filePathsFromClipboard,
  isImageFile,
  isImagePath,
  isPdfFile,
  pathFromFileUrl,
  splitPasteFiles,
} from "../attach";
import { fileTypeIconUrl } from "../fileIcons";
import { findMentionAt } from "../composerMentionEditor";
import { ProjectBindMenu } from "./ProjectBindMenu";
import {
  ComposerMentionDraft,
  type ComposerMentionDraftHandle,
} from "./ComposerMentionDraft";
import {
  getSessionModelSettings,
  getSettings,
  inspectPdf,
  readArtifact,
  sessionSkills,
  setSessionModelSettings,
  suggestFiles,
  type ModelControls,
  type SessionSkillRow,
  type SuggestedFile,
} from "../api";
import { skillDisplayTitle as skillSlashTitle, skillSlashSummary } from "../skillDisplay";
import { formatTokens, totalTokens } from "../usage";
import { clearDraft, loadDraft, saveDraft, type ComposerDraft } from "./composerDraft";
import { Dropdown, type Option } from "./Dropdown";
import { Icon } from "./Icon";
import { Toggle } from "./Toggle";
import {
  cancelDictation,
  getDictationLevel,
  getDictationStatus,
  isTauri,
  startDictation,
  stopDictation,
  type DictationStatus,
} from "../tauri";
import { ADD_TO_COMPOSER_EVENT } from "./Markdown";

// Plan + Custom hidden for this release (owner ask 2026-07-22): Plan's approval flow isn't
// polished enough to ship, and Custom (config.toml auto-allow rules) is a power-user mode
// with no in-app explanation. The server still honors both — a session already in one of
// those modes keeps working; the picker just doesn't offer them.
// "auto" is the legacy wire value for Bypass approvals (server: Mode.BYPASS_APPROVALS) —
// kept so saved sessions and configs keep working. Auto-Approve ("auto-approve") is the
// reviewer mode (spec: reviewed-auto-mode.md); it appears only when the server says the
// feature flag is on, wired in the settings pass — until then the picker omits it.
// `caution` prefixes the label with a warning triangle; `gated` hides the entry unless the
// server's auto_approve flag is on. Picker-local extensions of Dropdown's Option.
type ModeOption = Option & { caution?: boolean; gated?: boolean };

// "auto" is the legacy wire value for Bypass approvals (server: Mode.BYPASS_APPROVALS).
// Auto-approve is `gated`: shown only when getSettings().auto_approve is true (the feature
// flag, off by default).
// Labels/descriptions are i18n keys (resolved at render via t()); kept as keys here so the
// module-level constant stays outside the component without losing translation.
const PERMISSION_OPTIONS: ModeOption[] = [
  { value: "discuss", label: "composer.mode.discuss", description: "composer.mode.discuss_desc" },
  { value: "interactive", label: "composer.mode.interactive", description: "composer.mode.interactive_desc" },
  {
    value: "auto-approve",
    label: "composer.mode.auto_approve",
    description: "composer.mode.auto_approve_desc",
    gated: true,
  },
  {
    // The wire value is the server's real name; "auto" (the legacy spelling saved by
    // older sessions and configs) is folded onto it by `canonicalMode`.
    value: "bypass-approvals",
    label: "composer.mode.auto",
    description: "composer.mode.auto_desc",
    caution: true,
  },
];

/** The server's name for a mode value: the legacy "auto" reads as "bypass-approvals". */
export function canonicalMode(value: string): string {
  return value === "auto" ? "bypass-approvals" : value;
}

/** The picker's label for a mode value ("auto-approve" -> "Auto-approve"). Exported so the
 * transcript's mode markers read the same names the user just chose from. */
export function modeLabel(value: string): string {
  const option = PERMISSION_OPTIONS.find((o) => o.value === canonicalMode(value));
  return option ? getI18n().t(option.label) : value;
}

// No hardcoded model fallback: until the server supplies the list (a few seconds after a
// cold app boot), the picker renders a disabled "Loading models…" chip. A baked-in list
// goes stale and silently offers ids the backend never confirmed (caught 2026-07-21).

// Drop the provider prefix for display (anthropic:claude-opus-4-8 → claude-opus-4-8); full id on hover.
const shortModel = (m: string) => (m.includes(":") ? m.split(":").slice(1).join(":") : m);

// Identify an attachment by name + payload/path so duplicates collapse to one chip.
const attKey = (a: Attachment) => {
  if (a.kind === "text") return `t:${a.name}:${a.text?.length ?? 0}`;
  if (a.kind === "file") return `f:${a.name}:${a.path || ""}`;
  return `${a.kind[0]}:${a.name}:${a.data_url?.length ?? 0}:${a.path || ""}`;
};
/** Stable chip id for the mention editor — real path, else a media: key so path-less paste stays inline. */
const chipKey = (a: Attachment) => {
  const p = (a.path || "").trim();
  return p || `media:${attKey(a)}`;
};
/**
 * Hover preview for image chips — durable `data:` URLs only.
 * Tauri `convertFileSrc` / `file:` often 404 outside asset scope (broken "?" icon);
 * Markdown image chips already learned this — see `isDurablePreviewUrl`.
 */
const imagePreviewUrlFor = (
  a: Attachment,
  pathPreviewCache?: Map<string, string>,
): string | undefined => {
  if (a.data_url && (a.kind === "image" || isImagePath(a.name) || isImagePath(a.path || ""))) {
    return a.data_url;
  }
  const path = (a.path || "").trim();
  if (!path || path.startsWith("media:")) return undefined;
  if (!isImagePath(path) && !isImagePath(a.name)) return undefined;
  return pathPreviewCache?.get(path);
};

/** Load a path image into a data URL for composer chip hover (session API, then file fetch). */
async function loadChipImagePreview(sessionId: string | undefined, path: string): Promise<string | null> {
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (sessionId) {
    try {
      const content = await readArtifact(sessionId, trimmed);
      if (content?.data_url?.startsWith("data:")) return content.data_url;
    } catch {
      /* fall through */
    }
  }
  const att = await attachmentFromImagePath(trimmed);
  return att?.kind === "image" && att.data_url?.startsWith("data:") ? att.data_url : null;
}
const mergeAttachments = (cur: Attachment[], add: Attachment[]): Attachment[] => {
  const seen = new Set(cur.map(attKey));
  return [...cur, ...add.filter((a) => !seen.has(attKey(a)))].slice(0, 8);
};
/** Keep `@name` tokens unique when several clipboard blobs share a filename. */
const uniqueChipName = (name: string, taken: Set<string>) => {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let i = 2;
  while (taken.has(`${base}-${i}${ext}`)) i += 1;
  return `${base}-${i}${ext}`;
};
/** Append missing `@name` tokens so every attachment can render as an inline chip. */
const withChipTokens = (text: string, names: string[]) => {
  let next = text;
  for (const name of names) {
    const token = `@${name}`;
    if (next.includes(token)) continue;
    // No auto space — chip glues to preceding prose or chip (`正文@a` / `@a@b`).
    next = next.trimEnd() + token;
  }
  // Normalize drafts that still have spaces between consecutive chips.
  return next.replace(/(@[^\s@]+)\s+(?=@)/g, "$1");
};

interface Props {
  // Worker-pane variant: retain the shared input, attachments and send/stop;
  // omit session rebinding, model changes and global native dictation controls.
  compact?: boolean;
  mode: string;
  model: string;
  models?: string[];
  // Entries of `models` this machine cannot run (a coworker's `models:` list names them
  // regardless, spec §4): shown in the menu with a note, never hidden.
  unavailableModels?: string[];
  // The coworker's own `models:` list when none of it runs here: the "No model" chip
  // names what would work instead of a bare warning.
  wantedModels?: string[];
  modelLabels?: Record<string, string>; // curated display names (raw id when absent)
  // UX-055: saved per-model settings (context size, thinking) for the picker's notes,
  // and the way into Models & Keys' Pick a model dialog.
  modelConfig?: Record<string, { context_size?: number; thinking?: boolean }>;
  onPickModel?: () => void;
  // The model is FIXED once the session has history (§17): the picker renders ONLY on a fresh
  // session; after the first turn the fact lives in the topbar subtitle (§22) — no
  // interactive-then-disabled control.
  running: boolean;
  // A proposal gate (team/items) is awaiting the user: the engine is suspended,
  // so `running` is true — but typing must stay possible, because a typed reply
  // IS an answer (decline-with-feedback). Unblocks Send while the gate is up.
  gateOpen?: boolean;
  // What the open gate is, for the placeholder: a proposal to adjust, or a question
  // whose answer the composer sends.
  gateKind?: "proposal" | "question";
  connected: boolean;
  // False when the default model's provider has no key — the composer shows a "connect a model"
  // banner and routes sends to setup (preserving the draft) instead of dropping them.
  modelReady?: boolean;
  onConnectModel?: () => void;
  onConfigureVoiceInput?: () => void;
  onSend: (text: string, attachments?: Attachment[], skill?: string) => void;
  // Feeds the "/" force-run popup (SKILLS-SPEC §4.1 #3): the popup lists this session's
  // effective skill menu. Absent (e.g. tests without sessions) → the popup never opens.
  sessionId?: string;
  onInterrupt: () => void;
  onModeChange: (mode: string) => void;
  // §11.6: a team worker has no mode of its own — approvals follow its lead. Renders a
  // read-only chip in place of the Mode menu.
  followsLead?: boolean;
  onModelChange: (model: string) => void;
  // When set (Code/Cowork), the Mode menu is shown. The folder/roots + branch controls left the
  // composer for the Session settings drawer (§22) — folder access is standing session config.
  workspace?: string;
  // Unattended / send-approvals-to-Inbox — folded into the Mode menu (§22): "who approves, and
  // when" is one mental model. Absent handler = no toggle (e.g. Chat).
  unattended?: boolean;
  onUnattendedChange?: (on: boolean) => void;
  // Attendance "auto" (the third position): the engine answers questions and requests
  // by fixed rule while nobody is there. Absent handler = no toggle.
  attendance?: "attended" | "inbox" | "auto";
  onAutoAnswerChange?: (on: boolean) => void;
  // The pending-approval card rendered above the input (plan / work-items / team / tool /
  // folder requests). Attended sessions only — Unattended parks the prompt in the Inbox.
  approvalSlot?: ReactNode;
  statusSlot?: ReactNode;
  teamSlot?: ReactNode;
  // The plan dock: rendered fused to the input box's top edge (flattens its corners).
  planSlot?: ReactNode;
  // UX-044: "View & edit…" in the Project memory submenu routes to the memory panel.
  onOpenMemory?: () => void;
  // Push text + attachments into the composer (e.g. a start-panel task card). The `nonce` makes
  // repeated identical prefills re-apply; the user can still edit before sending.
  prefill?: { text: string; attachments?: Attachment[]; nonce: number };
  // Changes when the active conversation changes; clears any unsent draft.
  resetKey?: string;
  // Surface-specific hint shown in the empty contentEditable draft.
  placeholder?: string;
  // Per-session token usage (OPE-42) — absent/empty hides the usage chip entirely
  // (older servers, backends that don't report usage, fresh sessions).
  usage?: SessionUsage;
  // Context-window size (tokens) of the ACTIVE model, from the curated matrix;
  // undefined hides the fill meter (unverified/custom models) but keeps the counts.
  contextWindow?: number;
  // Settings toggle (default off): true shows the fill bar instead of the session total.
  contextBar?: boolean;
  // §8.4 breaker tripped this turn: the mode chip says so quietly until the turn ends
  // or an ask_user answer resets the streak.
  reviewerPaused?: boolean;
  /** Current session coworker — left toolbar, beside mode (ref: avatar + name chip). */
  coworkerLabel?: string;
}

export function Composer(props: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  /** Path → data: URL for `@file` image chips that were attached path-only (no inline bytes). */
  const [chipImagePreviewByPath, setChipImagePreviewByPath] = useState<Map<string, string>>(
    () => new Map(),
  );
  const chipImagePreviewByPathRef = useRef(chipImagePreviewByPath);
  chipImagePreviewByPathRef.current = chipImagePreviewByPath;
  const chipPreviewInflight = useRef(new Set<string>());
  // "/" force-run (SKILLS-SPEC §4.1 #3). The popup derives from the draft: it is open while
  // the text is a bare "/query" (no whitespace yet) and no skill is picked. Selecting a row
  // inserts "/name " INLINE in the box (Claude-Code style — the slash text IS the state);
  // the user keeps typing after it, and on send the prefix is stripped while the skill name
  // rides the user_message as its own field. Editing the prefix away un-picks the skill.
  const [pendingSkill, setPendingSkill] = useState<SessionSkillRow | null>(null);
  const [slashSkills, setSlashSkills] = useState<SessionSkillRow[] | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const prefixIntact =
    pendingSkill !== null &&
    (text === `/${pendingSkill.name}` || text.startsWith(`/${pendingSkill.name} `));
  useEffect(() => {
    if (pendingSkill && !prefixIntact) setPendingSkill(null);
  }, [pendingSkill, prefixIntact]);
  const slashQuery =
    !prefixIntact && props.sessionId && text.startsWith("/") && !/\s/.test(text.slice(1))
      ? text.slice(1).toLowerCase()
      : null;
  const slashMatches = (slashSkills ?? []).filter((s) => {
    const q = (slashQuery ?? "").trim().toLowerCase();
    if (!q) return true;
    const title = skillSlashTitle(s.name, s.description).toLowerCase();
    const summary = skillSlashSummary(s.name, s.description).toLowerCase();
    return (
      s.name.toLowerCase().includes(q) ||
      title.includes(q) ||
      summary.includes(q) ||
      (s.description || "").toLowerCase().includes(q)
    );
  });
  useEffect(() => {
    // Fetch on each popup open (fresh menu); drop when closed.
    if (slashQuery === null) {
      setSlashSkills(null);
      setSlashIndex(0);
      return;
    }
    if (slashSkills === null && props.sessionId) {
      sessionSkills(props.sessionId, props.workspace)
        .then((all) => setSlashSkills(all.filter((s) => s.enabled)))
        .catch(() => setSlashSkills([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slashQuery === null]);
  const mentionDraftRef = useRef<ComposerMentionDraftHandle | null>(null);
  /** Bumps on each addFiles start / submit clear so stale async landings are dropped. */
  const attachGen = useRef(0);
  const [caret, setCaret] = useState(0);
  const [caretHint, setCaretHint] = useState<number | null>(null);
  const pickSkill = (s: SessionSkillRow) => {
    setPendingSkill(s);
    setText(`/${s.name} `);
    setCaretHint(`/${s.name} `.length);
    setCaret(`/${s.name} `.length);
    mentionDraftRef.current?.focus();
  };

  // Path-only image `@` chips: fetch durable data: previews (convertFileSrc is unreliable).
  useEffect(() => {
    for (const a of attachments) {
      const path = (a.path || "").trim();
      if (!path || path.startsWith("media:")) continue;
      if (!isImagePath(path) && !isImagePath(a.name)) continue;
      if (a.data_url?.startsWith("data:")) continue;
      if (chipImagePreviewByPathRef.current.has(path) || chipPreviewInflight.current.has(path)) {
        continue;
      }
      chipPreviewInflight.current.add(path);
      void loadChipImagePreview(props.sessionId, path)
        .then((url) => {
          if (!url) return;
          setChipImagePreviewByPath((prev) => {
            if (prev.get(path) === url) return prev;
            const next = new Map(prev);
            next.set(path, url);
            return next;
          });
        })
        .finally(() => {
          chipPreviewInflight.current.delete(path);
        });
    }
  }, [attachments, props.sessionId]);

  // Drop preview cache entries for chips that left the draft.
  useEffect(() => {
    const live = new Set(
      attachments
        .map((a) => (a.path || "").trim())
        .filter((p) => p && !p.startsWith("media:")),
    );
    setChipImagePreviewByPath((prev) => {
      let changed = false;
      const next = new Map<string, string>();
      for (const [k, v] of prev) {
        if (live.has(k)) next.set(k, v);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [attachments]);

  // Every attachment is an inline chip in the contenteditable (same line box as the caret).
  // Path-less media use a synthetic `media:…` chipKey so they never sit in an external pill row.
  // Memoize: a fresh array every render re-triggers the mention editor layout effect.
  const mentionAtts = useMemo(
    () =>
      attachments.map((a) => ({
        name: a.name,
        path: chipKey(a),
        imagePreviewUrl: imagePreviewUrlFor(a, chipImagePreviewByPath),
      })),
    [attachments, chipImagePreviewByPath],
  );

  // `@` picker — only for a fresh `@query`. Chips already in the draft are done
  // (no re-match / no suggest against landed tokens).
  const atMention =
    slashQuery !== null || !props.sessionId
      ? null
      : findMentionAt(caret, text, mentionAtts);
  const atQuery = atMention ? atMention.query : null;
  const [atFiles, setAtFiles] = useState<SuggestedFile[] | null>(null);
  const [atIndex, setAtIndex] = useState(0);
  const [atUnder, setAtUnder] = useState<string | null>(null);
  useEffect(() => {
    if (atQuery === null) {
      setAtFiles(null);
      setAtIndex(0);
      setAtUnder(null);
      return;
    }
    if (!props.sessionId) return;
    let cancelled = false;
    const handle = window.setTimeout(() => {
      suggestFiles(props.sessionId!, atQuery, atUnder || "")
        .then((list) => {
          if (cancelled) return;
          setAtFiles(list);
          setAtIndex(0);
        })
        .catch(() => {
          if (!cancelled) setAtFiles([]);
        });
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [atQuery, atUnder, props.sessionId]);

  const fileIcon = (f: SuggestedFile): Parameters<typeof Icon>[0]["name"] => {
    if (f.dir) return "folder";
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return "image";
    if (["html", "htm", "py", "js", "ts", "tsx", "jsx", "json", "css", "md"].includes(ext)) return "fileCode";
    return "file";
  };

  /** Insert inline `@name` chip + path attachment (flowgame A — no byte upload). */
  const pickAtFile = (f: SuggestedFile) => {
    if (!props.sessionId || !atMention) return;
    if (f.dir) {
      const next = text.slice(0, atMention.start + 1);
      setAtUnder(f.abs_path);
      setText(next);
      setCaret(atMention.start + 1);
      setCaretHint(atMention.start + 1);
      mentionDraftRef.current?.focus();
      return;
    }
    const pathRef = f.abs_path || f.path;
    const after = text.slice(atMention.start + 1 + atMention.query.length);
    const inserted = `@${f.name}`;
    // flowgame: trailing space after `@name` so the caret has a real landing
    // (Blink otherwise parks after CE=false chip at the visual EOL / under the pill).
    const spacer = after.startsWith(" ") || after.startsWith("\n") ? "" : " ";
    const nextText = text.slice(0, atMention.start) + inserted + spacer + after;
    const nextCaret = atMention.start + inserted.length + spacer.length;
    setText(nextText);
    setAttachments((cur) =>
      mergeAttachments(cur, [{ kind: "file", name: f.name, path: pathRef }]),
    );
    // Chip is landed — close picker immediately; do not keep matching.
    setAtFiles(null);
    setAtUnder(null);
    setAtIndex(0);
    setCaret(nextCaret);
    setCaretHint(nextCaret);
    mentionDraftRef.current?.focus();
  };

  const removeMention = (path: string) => {
    // Fallback when Draft couldn't remove the chip node itself (DOM-first path
    // in ComposerMentionDraft handles × / Backspace and re-pins the caret).
    const hit = mentionAtts.find((m) => m.path === path);
    if (!hit) return;
    const re = new RegExp(`@${hit.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s?`);
    const at = text.search(re);
    const nextText = text.replace(re, "").replace(/[ \t]{2,}/g, " ");
    const nextCaret = Math.max(0, at < 0 ? Math.min(caret, nextText.length) : at);
    setText(nextText);
    setAttachments((cur) => cur.filter((a) => chipKey(a) !== path));
    setCaret(nextCaret);
    setCaretHint(nextCaret);
  };

  const [dragging, setDragging] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  // UX-044: which "This session" submenu is open (bindings live server-side).
  const [bindMenu, setBindMenu] = useState<"memory" | "board" | null>(null);
  // Bindings need a session and a workspace surface (Chat has neither).
  const sessionRows = !props.compact && Boolean(props.sessionId && props.workspace !== undefined);
  const bindRow = (icon: "book" | "table", label: string, kind: "memory" | "board") => (
    <button
      className={
        "w-full flex items-center gap-2.5 px-3 py-1.5 text-ui text-left hover:bg-paper" +
        (bindMenu === kind ? " bg-paper" : "")
      }
      onClick={() => setBindMenu(bindMenu === kind ? null : kind)}
    >
      <Icon name={icon} size={15} className="shrink-0 text-muted" />
      <span className="flex-1">{label}</span>
      <Icon name="chevronRight" size={12} className="shrink-0 text-faint" />
    </button>
  );
  const [dictation, setDictation] = useState<DictationStatus | null>(null);
  const [dictationBusy, setDictationBusy] = useState<string | null>(null);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const noticeTimer = useRef<number | null>(null);

  // Latest draft, mirrored each render so unmount/cleanup and the session-switch effect can
  // persist exactly what the user last typed, however state changes between renders.
  const draftRef = useRef<ComposerDraft>({ text: "", attachments: [], skill: null });
  draftRef.current = { text, attachments, skill: pendingSkill };
  // The resetKey this Composer last rendered with; lets the session-switch effect know the
  // session we're LEAVING in order to save its draft before restoring the incoming one.
  const prevResetKey = useRef<string | undefined>(props.resetKey);

  // Rejected-attachment notice: visible ~8s, then clears (or on ✕).
  const showAttachNotice = (message: string) => {
    setAttachNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setAttachNotice(null), 8000);
  };

  useLayoutEffect(() => {
    const el = mentionDraftRef.current?.getElement();
    if (!el) return;
    el.style.height = "auto";
    // The cap must include the vertical PADDING: scrollHeight does, so a
    // padding-blind cap left the box ~20px short and scrolled the top padding
    // (plus the first line) out of the clip while typing (OPE-106). Six lines —
    // team briefs outgrew four.
    const cs = getComputedStyle(el);
    const pad =
      (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const line = parseFloat(cs.lineHeight) || 22;
    const max = line * 6 + pad;
    const next = Math.min(el.scrollHeight, max);
    // Floor matches CSS min-height so the cabin stays a tall writing surface.
    const minH = parseFloat(cs.minHeight) || 90;
    el.style.height = `${Math.max(next, minH)}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }, [text, attachments.length, mentionAtts.length]);

  // Persist the unsent draft per conversation: when the active session changes, save the
  // half-typed message / picked file under the session we're LEAVING, then restore whatever
  // draft is saved for the session we're ENTERING (rather than unconditionally wiping the box).
  // Declared BEFORE the prefill effect: when both fire in the same render (the Skills doorway
  // starts a new session AND prefills it), effects run in declaration order — the restore
  // runs first, so the prefill still lands on top of the fresh session.
  useEffect(() => {
    const prev = prevResetKey.current;
    const next = props.resetKey;
    prevResetKey.current = next;
    // Save the outgoing draft so it isn't lost on a session switch (first mount: nothing to save).
    if (prev && prev !== next) saveDraft(prev, draftRef.current);
    // Restore the incoming session's saved draft (none → empty box).
    const restored = loadDraft(next);
    // StrictMode replays effect cleanup before the restored state renders. Keep
    // that cleanup from persisting the initial empty state over the saved draft.
    const restoredAtts = restored?.attachments ?? [];
    const restoredText = withChipTokens(restored?.text ?? "", restoredAtts.map((a) => a.name));
    draftRef.current = restored
      ? { ...restored, text: restoredText, attachments: restoredAtts }
      : { text: "", attachments: [], skill: null };
    setText(restoredText);
    setAttachments(restoredAtts);
    setPendingSkill(restored?.skill ?? null);
    // Draft restore has no chips historically — push an explicit hint to paint
    // (or clear) the contenteditable. Stale hint rAFs are ignored when pending
    // caret was replaced (see ComposerMentionDraft).
    setCaret(restoredText.length);
    setCaretHint(restoredText.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.resetKey]);

  // Save the draft when the composer unmounts (e.g. navigating to Settings/Inbox or closing
  // the session view), so it survives leaving the page and is restored when you come back.
  useEffect(() => {
    const persist = () => {
      if (prevResetKey.current) saveDraft(prevResetKey.current, draftRef.current);
    };
    window.addEventListener("pagehide", persist);
    window.addEventListener("beforeunload", persist);
    return () => {
      persist();
      window.removeEventListener("pagehide", persist);
      window.removeEventListener("beforeunload", persist);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply a prefill (text + attachments) pushed from outside, then focus the composer. Applied at
  // most once per nonce (a ref guards against StrictMode/re-render double-fires), and attachments
  // are de-duplicated so the same file never lands twice.
  useEffect(() => {
    const p = props.prefill;
    if (!p) return;
    // No once-per-nonce ref guard: StrictMode's dev double-effect re-runs the
    // clear above AFTER a guarded prefill had applied, leaving the composer
    // empty. Re-applying is safe — setText is idempotent and the attachment
    // merge de-duplicates — and the [nonce] dep still scopes when this fires.
    const atts = p.attachments?.length ? p.attachments : [];
    const nextText = atts.length ? withChipTokens(p.text, atts.map((a) => a.name)) : p.text;
    setText(nextText);
    if (atts.length) setAttachments((cur) => mergeAttachments(cur, atts));
    setCaretHint(nextText.length);
    setCaret(nextText.length);
    mentionDraftRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.prefill?.nonce]);

  // Dictation is intentionally native-only: the browser/dev build remains a local server client
  // and never turns on the browser microphone or ships audio anywhere.
  useEffect(() => {
    if (props.compact || !isTauri()) return;
    const refresh = (event?: Event) => {
      const supplied = (event as CustomEvent<DictationStatus> | undefined)?.detail;
      if (supplied) {
        setDictation(supplied);
        return;
      }
      void getDictationStatus().then((status) => status && setDictation(status));
    };
    refresh();
    window.addEventListener("coworker:voice-input-changed", refresh);
    return () => window.removeEventListener("coworker:voice-input-changed", refresh);
  }, []);

  useEffect(() => {
    if (!dictation?.recording) {
      setRecordingSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setRecordingSeconds(Math.floor((Date.now() - started) / 1000));
    }, 250);
    return () => window.clearInterval(timer);
  }, [dictation?.recording]);

  // Live waveform: poll mic loudness at ~10Hz while recording; the bars scroll left so the
  // trace reads as a real input meter (owner catch on DMG #28 — the first cut's bars were
  // decorative constants and read as fake).
  const [levels, setLevels] = useState<number[]>([]);
  useEffect(() => {
    if (!dictation?.recording) {
      setLevels([]);
      return;
    }
    const timer = window.setInterval(() => {
      getDictationLevel().then((level) => {
        if (typeof level === "number") setLevels((cur) => [...cur.slice(-13), level]);
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [dictation?.recording]);

  useEffect(() => {
    if (!dictation?.recording) return;
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      void cancelDictation()
        .catch(() => undefined)
        .finally(() => {
          void getDictationStatus().then((status) => status && setDictation(status));
        });
    };
    window.addEventListener("keydown", cancelOnEscape);
    return () => window.removeEventListener("keydown", cancelOnEscape);
  }, [dictation?.recording]);

  const voiceReady = !!dictation?.supported && !!dictation?.model_verified && !!dictation?.test_passed;
  const recordingTime = `${Math.floor(recordingSeconds / 60)}:${String(recordingSeconds % 60).padStart(2, "0")}`;

  // Attach-time PDF thresholds (Settings → Token savings): a PDF over the user's page or
  // size limit is REJECTED with a visible notice — never attached, never silently dropped.
  // The rationale is token cost: a big PDF re-rides every turn of the conversation.
  const landInlineChips = (add: Attachment[]) => {
    if (!add.length) return;
    // Attachments first so onChange from imperative insert can resolve media: keys.
    setAttachments((cur) => mergeAttachments(cur, add));
    const mentions = add.map((a) => ({
      name: a.name,
      path: chipKey(a),
      imagePreviewUrl: imagePreviewUrlFor(a, chipImagePreviewByPath),
    }));
    // In-place DOM insert — avoids innerHTML rebuild stutter on rapid paste/delete.
    // insertMentions focuses and restores caret; do not focus() again (that parks caret at 0).
    const ok = mentionDraftRef.current?.insertMentions(mentions);
    if (!ok) {
      // Fallback only when DOM insert failed (e.g. linearized @tokens). Do not
      // focus() here — that parks caret at 0 before caretHint's layout rebuild.
      setText((prev) => {
        const next = withChipTokens(
          prev,
          add.map((a) => a.name),
        );
        setCaret(next.length);
        setCaretHint(next.length);
        return next;
      });
    }
  };

  const addPathMentions = (paths: string[]) => {
    const unique = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
    if (!unique.length) return;
    const taken = new Set(attachments.map((a) => a.name));
    const add: Attachment[] = unique.map((path) => {
      const base = path.split(/[/\\]/).pop() || path;
      const name = uniqueChipName(base, taken);
      taken.add(name);
      return { kind: "file" as const, name, path };
    });
    landInlineChips(add);
  };

  /** Split a FileList into path chips vs media pills — never both for the same file. */
  const attachDroppedOrPastFiles = (files: File[], uriPaths: string[] = []) => {
    const { pathMentions, media, imagePaths } = splitPasteFiles(files, uriPaths);
    if (pathMentions.length) addPathMentions(pathMentions);
    if (media.length) void addFiles(media);
    // Finder uri-list image paths with no File blob: load bytes so paste = access.
    if (imagePaths.length) void addImagePaths(imagePaths);
  };

  const addImagePaths = async (paths: string[]) => {
    const gen = ++attachGen.current;
    const read = (
      await Promise.all(paths.map((p) => attachmentFromImagePath(p)))
    ).filter(Boolean) as Attachment[];
    if (gen !== attachGen.current) return;
    if (read.length) {
      const taken = new Set(draftRef.current.attachments.map((a) => a.name));
      const named = read.map((a) => {
        const name = uniqueChipName(a.name, taken);
        taken.add(name);
        return name === a.name ? a : { ...a, name };
      });
      landInlineChips(named);
      return;
    }
    // Couldn't read bytes (browser / sandbox) — fall back to path chips so the paste isn't silent.
    addPathMentions(paths);
  };

  // Image card context menu → “添加到对话框”.
  const addImagePathsRef = useRef(addImagePaths);
  addImagePathsRef.current = addImagePaths;
  const addPathMentionsRef = useRef(addPathMentions);
  addPathMentionsRef.current = addPathMentions;
  useEffect(() => {
    const onAdd = (e: Event) => {
      const d = (e as CustomEvent<{ path?: string; absPath?: string; name?: string }>).detail;
      const p = (d?.absPath || d?.path || "").trim();
      if (!p) return;
      if (
        /\.(png|jpe?g|gif|webp|svg|bmp|heic|heif)$/i.test(p) ||
        /\.(png|jpe?g|gif|webp|svg)$/i.test(d?.name || "")
      ) {
        void addImagePathsRef.current([p]);
      } else {
        addPathMentionsRef.current([p]);
      }
    };
    window.addEventListener(ADD_TO_COMPOSER_EVENT, onAdd);
    return () => window.removeEventListener(ADD_TO_COMPOSER_EVENT, onAdd);
  }, []);

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    const gen = ++attachGen.current;
    // Images always inline (data_url) even with an abs path — paste means the model can see them.
    // Other on-disk files stay `@` path chips; path-less non-images stay media.
    const pathMentions: string[] = [];
    const remaining: File[] = [];
    for (const f of list) {
      if (isImageFile(f)) {
        remaining.push(f);
        continue;
      }
      const path = fileAbsPath(f);
      if (path) pathMentions.push(path);
      else remaining.push(f);
    }
    if (pathMentions.length) addPathMentions(pathMentions);
    if (!remaining.length) return;

    let maxPages = 20;
    let maxMb = 10;
    if (remaining.some(isPdfFile)) {
      try {
        const s = await getSettings();
        if (s.pdf_max_pages) maxPages = s.pdf_max_pages;
        if (s.pdf_max_mb) maxMb = s.pdf_max_mb;
      } catch {
        /* offline settings fetch — fall back to defaults */
      }
    }
    if (gen !== attachGen.current) return;
    const accepted: File[] = [];
    for (const file of remaining) {
      if (isPdfFile(file) && file.size > maxMb * 1024 * 1024) {
        showAttachNotice(
          t("composer.pdf_too_big", { name: file.name, mb: (file.size / 1024 / 1024).toFixed(1), limit: maxMb }),
        );
        continue;
      }
      accepted.push(file);
    }
    const read = (await Promise.all(accepted.map(attachmentFromFile))).filter(Boolean) as Attachment[];
    if (gen !== attachGen.current) return;
    const next: Attachment[] = [];
    const pathOnly: Attachment[] = [];
    for (const a of read) {
      if (a.kind === "pdf" && a.data_url) {
        const info = await inspectPdf(a.data_url).catch(() => null);
        if (info?.ok && (info.pages ?? 0) > maxPages) {
          showAttachNotice(
            t("composer.pdf_too_many_pages", { name: a.name, pages: info.pages, limit: maxPages }),
          );
          continue;
        }
        if (info && !info.ok) {
          showAttachNotice(t("composer.pdf_unreadable", { name: a.name, error: info.error || t("composer.pdf_could_not_read") }));
          continue;
        }
      }
      if (a.kind === "file") pathOnly.push(a);
      else next.push(a);
    }
    if (gen !== attachGen.current) return;
    if (pathOnly.length) addPathMentions(pathOnly.map((a) => a.path!).filter(Boolean));
    if (next.length) {
      // Path-less image/pdf/text: keep bytes for send, but land as inline chips (same line box).
      const taken = new Set([
        ...draftRef.current.attachments.map((a) => a.name),
        ...pathOnly.map((a) => a.name),
      ]);
      const named = next.map((a) => {
        const name = uniqueChipName(a.name, taken);
        taken.add(name);
        return name === a.name ? a : { ...a, name };
      });
      landInlineChips(named);
    }
  };

  // The "+" menu offers typed shortcuts; each just narrows the OS picker's filter.
  const pickFiles = (accept: string) => {
    setAttachMenuOpen(false);
    if (fileInput.current) {
      fileInput.current.accept = accept;
      fileInput.current.click();
    }
  };

  const needsModel = props.modelReady === false;

  const submit = () => {
    // While the "/" or "@" popup is open the draft is a query, not a message — never send it.
    if (slashQuery !== null || atQuery !== null) return;
    // The visible "/name " prefix is UI state, not message text — strip it for the send;
    // the skill rides as its own field. (Named `body`, not `t`, so it can't shadow i18n's t.)
    const skill = prefixIntact ? pendingSkill!.name : undefined;
    const body = (skill ? text.slice(skill.length + 1) : text).trim();
    if (
      !props.connected ||
      (!body && attachments.length === 0 && !skill) ||
      (props.running && !props.gateOpen) ||
      dictation?.recording ||
      dictationBusy
    )
      return;
    // No model connected: keep the draft (don't drop it) and send the user to setup instead.
    if (needsModel) {
      props.onConnectModel?.();
      return;
    }
    props.onSend(body, attachments, skill);
    attachGen.current += 1;
    setText("");
    setAttachments([]);
    setPendingSkill(null);
    // The message is away — drop the persisted draft so it isn't restored on a later visit.
    if (props.resetKey) clearDraft(props.resetKey);
  };

  const onKey = (e: React.KeyboardEvent) => {
    // Enter confirms the active IME candidate before it means "send". WebKit may
    // report the composition keydown with the legacy 229 key code, so keep that
    // fallback alongside the standards-based isComposing flag.
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;

    if (slashQuery !== null) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => Math.min(i + 1, Math.max(slashMatches.length - 1, 0)));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setText("");
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const chosen = slashMatches[slashIndex];
        if (chosen) pickSkill(chosen);
        return;
      }
    }
    if (atQuery !== null) {
      const rows = atFiles ?? [];
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setAtIndex((i) => Math.min(i + 1, Math.max(rows.length - 1, 0)));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setAtIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (atMention) {
          setText(
            text.slice(0, atMention.start) +
              text.slice(atMention.start + 1 + atMention.query.length),
          );
        }
        setAtUnder(null);
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
        e.preventDefault();
        const chosen = rows[atIndex];
        if (chosen) pickAtFile(chosen);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const dt = e.clipboardData;
    // Finder/Explorer copy: File items and/or text/uri-list file:// lines — not only images.
    const fromItems = Array.from(dt.items || [])
      .filter((it) => it.kind === "file")
      .map((it) => it.getAsFile())
      .filter(Boolean) as File[];
    const fromList = Array.from(dt.files || []);
    const files = fromItems.length ? fromItems : fromList;
    const uriPaths = filePathsFromClipboard(dt);

    if (files.length || uriPaths.length) {
      e.preventDefault();
      attachDroppedOrPastFiles(files, uriPaths);
      return;
    }
    // Single absolute path pasted as plain text.
    const plain = (() => {
      try {
        return (dt.getData("text/plain") || "").trim();
      } catch {
        return "";
      }
    })();
    if (!plain || plain.includes("\n")) return;
    const fromUrl = pathFromFileUrl(plain);
    if (fromUrl || plain.startsWith("/") || /^[A-Za-z]:[\\/]/.test(plain)) {
      e.preventDefault();
      addPathMentions([fromUrl || plain]);
    }
  };

  const toggleDictation = async () => {
    if (!isTauri() || dictationBusy) return;
    setDictationError(null);
    try {
      if (dictation?.recording) {
        setDictationBusy(t("composer.starting_transcribe"));
        const transcript = await stopDictation();
        if (transcript === null) throw new Error(t("composer.err_transcribe"));
        if (transcript.trim()) {
          setText((draft) => (draft.trim() ? `${draft.trimEnd()} ${transcript.trim()}` : transcript.trim()));
        }
        setDictation(await getDictationStatus());
        mentionDraftRef.current?.focus();
        return;
      }

      const status = dictation || (await getDictationStatus());
      if (!status) throw new Error(t("composer.err_dictation_unavailable"));
      if (!status.supported || !status.model_verified || !status.test_passed) {
        props.onConfigureVoiceInput?.();
        return;
      }
      setDictationBusy(t("composer.starting_mic"));
      const recording = await startDictation();
      if (!recording?.recording) throw new Error(t("composer.err_mic_start"));
      setDictation(recording);
    } catch (error) {
      setDictationError(error instanceof Error ? error.message : t("composer.err_dictation_unavailable"));
      const status = await getDictationStatus();
      if (status) setDictation(status);
    } finally {
      setDictationBusy(null);
    }
  };

  const modelsLoaded = !!(props.models && props.models.length);
  // UX-055: the picker groups models by where they run and notes each one's saved
  // context and thinking; the label drops the provider when it sits on the row's note.
  const localPrefixes = ["ollama:", "llamacpp:", "vllm:"];
  const isLocalModel = (m: string) => localPrefixes.some((p) => m.startsWith(p));
  const modelOptions: Option[] = Array.from(
    new Set([props.model, ...(props.models || [])]),
  ).sort((a, b) => Number(isLocalModel(b)) - Number(isLocalModel(a))).map((m) => {
    const full = props.modelLabels?.[m] || shortModel(m);
    const [name, provider] = full.split(" · ");
    const cfg = props.modelConfig?.[m];
    const notes = isLocalModel(m)
      ? [cfg?.context_size ? `${Math.round(cfg.context_size / 1024)}K` : "", cfg?.thinking ? t("composer.model.thinking") : ""]
      : [provider || (m.includes(":") ? m.split(":")[0] : "")];
    return {
      value: m,
      label: name,
      group: t(isLocalModel(m) ? "composer.model.group_local" : "composer.model.group_cloud"),
      meta: notes.filter(Boolean).join(" · "),
      ...(props.unavailableModels?.includes(m)
        ? { description: t("onmachine.composer.model_unavailable") }
        : {}),
    };
  });

  const iconBtn = "composer-icon-btn shrink-0";

  // UX-048: the model pill shows the model NAME; provider and the context line live in its
  // tooltip. Curated labels read "Claude Sonnet 4.6 · Anthropic" — the part before the dot is
  // the name (same split the old header subtitle used). The context ring (OPE-42 meter, now
  // inside the pill) needs a known window; the setting governs the ring, never the tooltip.
  const fullModelLabel = props.modelLabels?.[props.model] || shortModel(props.model);
  const modelName = fullModelLabel.split(" · ")[0];
  const hasUsage = !!props.usage && totalTokens(props.usage) > 0;
  const ctxPct =
    hasUsage && props.contextWindow
      ? Math.min(100, Math.round((props.usage!.context / props.contextWindow) * 100))
      : null;
  const ctxLine = !hasUsage
    ? ""
    : ctxPct !== null
      ? t("onmachine.composer.context_line", {
          pct: ctxPct,
          used: formatTokens(props.usage!.context),
          window: formatTokens(props.contextWindow as number),
        })
      : t("onmachine.composer.context_unknown", { used: formatTokens(props.usage!.context) });
  const providerName =
    fullModelLabel.split(" · ")[1] ||
    (props.model.includes(":") ? props.model.split(":")[0] : "");
  const modelTip = (
    <>
      <div className="dd-tip-title">{modelName}</div>
      {providerName && <div className="dd-tip-sub">{providerName}</div>}
      <div className="dd-tip-row">
        <ContextRing pct={ctxPct} size={14} />
        <span>{ctxLine || t("onmachine.composer.no_usage")}</span>
      </div>
      <div className="dd-tip-hint">{t("onmachine.composer.click_change_model")}</div>
    </>
  );

  // The send button is accent only when there's something to send — subtle grey otherwise, so the
  // composer isn't carrying a constant blue dot.
  // A pinned /skill is sendable content on its own (tester catch 2026-07-26: the arrow
  // stayed grey after picking a skill, reading as "stuck").
  const hasContent = text.trim().length > 0 || attachments.length > 0 || !!pendingSkill;

  return (
    <div className="composer-wrap px-6 pb-2 pt-1">
      {props.statusSlot && <div className="max-w-3xl mx-auto mb-3">{props.statusSlot}</div>}
      {props.approvalSlot}

      {dictationError && (
        <div className="max-w-3xl mx-auto mb-2 px-1 text-meta text-red-600" role="alert">
          {dictationError}
        </div>
      )}

      {/* Rejected-attachment notice (PDF over the user's Token-savings thresholds). */}
      {attachNotice && (
        <div
          data-testid="attach-notice"
          className="max-w-3xl mx-auto mb-1.5 flex items-center gap-2 rounded-lg border border-warnInk/30 bg-warnSoft px-3 py-1.5 text-ui text-warnInk"
        >
          <span className="flex-1">{attachNotice}</span>
          <button
            className="shrink-0 opacity-60 hover:opacity-100"
            onClick={() => setAttachNotice(null)}
            title={t("common.dismiss")}
          >
            ✕
          </button>
        </div>
      )}

      {props.teamSlot}
      {props.planSlot}
      <div
        className={
          "composer composer-cabin max-w-3xl mx-auto" +
          (props.planSlot ? " cabin-flush-top" : "") +
          (dragging ? " dragging" : "")
        }
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const files = Array.from(e.dataTransfer.files || []);
          const uriPaths = filePathsFromClipboard(e.dataTransfer);
          if (!files.length && !uriPaths.length) return;
          attachDroppedOrPastFiles(files, uriPaths);
        }}
      >
        {/* "/" force-run popup — floats above the cabin like the `@` file picker. */}
        {slashQuery !== null && (
          <div
            className="composer-at-popup composer-skill-popup"
            data-testid="skill-popup"
            role="listbox"
            aria-label={t("onmachine.composer.skills_aria")}
          >
            {slashSkills === null ? (
              <div className="px-2.5 py-2 text-meta text-faint">{t("onmachine.composer.skills_loading")}</div>
            ) : slashMatches.length === 0 ? (
              <div className="px-2.5 py-2 text-meta text-faint">{t("onmachine.composer.skills_none")}</div>
            ) : (
              <>
                <div className="composer-skill-section" aria-hidden="true">
                  {t("onmachine.composer.skills_section", { count: slashMatches.length })}
                </div>
                {slashMatches.map((s, i) => {
                  const title = skillSlashTitle(s.name, s.description);
                  const summary = skillSlashSummary(s.name, s.description);
                  return (
                    <button
                      key={s.name}
                      type="button"
                      role="option"
                      aria-selected={i === slashIndex}
                      aria-label={summary ? `${s.name} — ${summary}` : s.name}
                      className={
                        "composer-at-row composer-skill-row" + (i === slashIndex ? " is-active" : "")
                      }
                      title={s.description || s.name}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSlashIndex(i)}
                      onClick={() => pickSkill(s)}
                    >
                      <span className="composer-skill-name">{title}</span>
                      {summary ? (
                        <span className="composer-skill-summary">{summary}</span>
                      ) : null}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        )}
        {/* "@" workspace file picker — floats above the cabin (not in-flow). */}
        {atQuery !== null && (
          <div
            className="composer-at-popup"
            data-testid="file-at-popup"
            role="listbox"
            aria-label={t("composer.at_files_aria")}
          >
            {atUnder && (
              <button
                type="button"
                className="composer-at-row text-muted"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setAtUnder(null);
                  const next = text.slice(0, atMention!.start + 1);
                  setText(next);
                  setCaret(atMention!.start + 1);
                  setCaretHint(atMention!.start + 1);
                  mentionDraftRef.current?.focus();
                }}
              >
                <Icon name="folder" size={15} className="shrink-0 text-faint" />
                <span className="composer-at-name">{t("composer.at_files_back")}</span>
                <span className="composer-at-path" title={atUnder}>
                  {atUnder}
                </span>
              </button>
            )}
            {atFiles === null ? (
              <div className="px-2.5 py-2 text-meta text-faint">{t("composer.at_files_loading")}</div>
            ) : atFiles.length === 0 ? (
              <div className="px-2.5 py-2 text-meta text-faint">{t("composer.at_files_none")}</div>
            ) : (
              atFiles.map((f, i) => {
                const typeIco = !f.dir ? fileTypeIconUrl(f.name) : undefined;
                return (
                <button
                  key={f.abs_path}
                  type="button"
                  role="option"
                  aria-selected={i === atIndex}
                  className={"composer-at-row" + (i === atIndex ? " is-active" : "")}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setAtIndex(i)}
                  onClick={() => pickAtFile(f)}
                >
                  {typeIco ? (
                    <img
                      src={typeIco}
                      alt=""
                      className="shrink-0"
                      style={{ width: 16, height: 16, objectFit: "contain" }}
                    />
                  ) : (
                    <Icon name={fileIcon(f)} size={15} className="shrink-0 text-muted" />
                  )}
                  <span className="composer-at-name">{f.name}</span>
                  <span className="composer-at-path" title={f.abs_path}>
                    {f.abs_path}
                  </span>
                </button>
                );
              })
            )}
          </div>
        )}
        {/* All attachments (path + path-less media) render as inline chips inside the draft. */}
        <div
          className="composer-draft"
          onClick={(e) => {
            if (e.target === e.currentTarget) mentionDraftRef.current?.focus();
          }}
        >
          <ComposerMentionDraft
            ref={mentionDraftRef}
            text={text}
            mentions={mentionAtts}
            skillName={pendingSkill?.name ?? null}
            caretHint={caretHint}
            onCaretHintApplied={() => setCaretHint(null)}
            ariaLabel={props.placeholder}
            placeholder={
              mentionAtts.length
                ? ""
                : props.gateOpen
                  ? t(props.gateKind === "question" ? "composer.placeholder_question" : "composer.placeholder_gate")
                  : props.placeholder || t("composer.placeholder")
            }
            onChange={(nextText, nextMentions) => {
              setText(nextText);
              setAttachments((cur) => {
                const byKey = new Map(cur.map((a) => [chipKey(a), a]));
                const kept: Attachment[] = [];
                const seen = new Set<string>();
                for (const m of nextMentions) {
                  if (seen.has(m.path)) continue;
                  seen.add(m.path);
                  const prev = byKey.get(m.path);
                  if (prev) {
                    kept.push(prev.name === m.name ? prev : { ...prev, name: m.name });
                    continue;
                  }
                  // New path mention from typed `@` re-chip (no prior attachment row).
                  if (!m.path.startsWith("media:")) {
                    kept.push({ kind: "file", name: m.name, path: m.path });
                  }
                }
                return kept.slice(0, 8);
              });
            }}
            onCaretChange={setCaret}
            onKeyDown={onKey}
            onPaste={onPaste}
            onRemoveMention={removeMention}
            onRemoveSkill={() => setPendingSkill(null)}
          />
        </div>

        {/* Cabin toolbar: left = capabilities / mode · right = model / voice / send */}
        <div className="composer-toolbar px-2.5 pb-2.5 pt-0.5 flex min-w-0 items-center gap-1">
          {/* + attach menu */}
          <div className="relative">
            <button
              className={iconBtn + (attachMenuOpen ? " is-active" : "")}
              title={t("composer.attach")}
              aria-label={t("composer.attach")}
              onClick={() => setAttachMenuOpen((v) => !v)}
            >
              <Icon name="plus" size={18} className="composer-tool-ico" />
            </button>
            {attachMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-30"
                  onClick={() => {
                    setAttachMenuOpen(false);
                    setBindMenu(null);
                  }}
                />
                <div className="absolute z-40 bottom-full mb-1 left-0 min-w-[200px] rounded-xl border border-line bg-panel shadow-2xl py-1.5">
                  {sessionRows && (
                    <div className="px-3 pt-1 pb-0.5 text-[10.5px] font-medium text-faint">
                      {t("composer.attach_this_message")}
                    </div>
                  )}
                  {attachItem("image", t("composer.attach_image"), () => pickFiles("image/*"))}
                  {attachItem("file", "PDF", () => pickFiles("application/pdf,.pdf"))}
                  {attachItem(
                    "fileCode",
                    t("composer.attach_other"),
                    () => pickFiles("text/*,.md,.csv,.json,.yaml,.yml,.log,.py,.ts,.tsx,.js,.rs,.go,.toml"),
                  )}
                  {sessionRows && (
                    <>
                      <div className="my-1 border-t border-line" />
                      <div className="px-3 pt-0.5 pb-0.5 text-[10.5px] font-medium text-faint">
                        {t("composer.attach_this_session")}
                      </div>
                      {bindRow("book", t("composer.bind_memory"), "memory")}
                      {bindRow("table", t("composer.bind_board"), "board")}
                    </>
                  )}
                </div>
                {bindMenu && props.sessionId && (
                  <ProjectBindMenu
                    sessionId={props.sessionId}
                    kind={bindMenu}
                    onClose={() => {
                      setBindMenu(null);
                      setAttachMenuOpen(false);
                    }}
                    onOpenMemory={props.onOpenMemory}
                  />
                )}
              </>
            )}
          </div>
          <input
            ref={fileInput}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />

          {/* Listening replaces the quiet middle controls with a LIVE waveform (mic RMS,
              polled ~10Hz, scrolling left) + elapsed time (§37). */}
          {dictation?.recording ? (
            <div className="voice-wave-row flex-1 flex items-center gap-2 ml-1" aria-hidden="true">
              <span className="voice-wave-line" />
              <span className="voice-wave-bars">
                {Array.from({ length: 14 }, (_, index) => {
                  const level = levels[levels.length - 14 + index] ?? 0;
                  return <i key={index} style={{ height: Math.round(4 + level * 24) }} />;
                })}
              </span>
              <span className="text-meta text-muted tabular-nums">{recordingTime}</span>
            </div>
          ) : props.followsLead ? (
            <span
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-meta text-muted shrink-0"
              data-testid="mode-follows-lead"
              title={t("onmachine.composer.follows_lead_title")}
            >
              {t("onmachine.composer.follows_lead")}
            </span>
          ) : props.workspace !== undefined ? (
            <ModeMenu
              reviewerPaused={props.reviewerPaused}
              mode={props.mode}
              onModeChange={props.onModeChange}
              unattended={props.unattended}
              onUnattendedChange={props.onUnattendedChange}
              attendance={props.attendance}
              onAutoAnswerChange={props.onAutoAnswerChange}
            />
          ) : null}

          {/* Left cluster (ref layout): + · mode · coworker — session “who / how”.
              Skip for team workers: “审批跟随负责人” already covers that role; naming the
              worker (股票工人) is jargon we keep off the storefront. */}
          {!props.compact &&
            !dictation?.recording &&
            !props.followsLead &&
            props.coworkerLabel?.trim() && (
            <span
              className="composer-coworker-chip max-w-[9rem] cursor-default shrink-0"
              title={t("composer.coworker_current", { name: props.coworkerLabel.trim() })}
              data-testid="composer-coworker"
            >
              <Icon name="user" size={12} className="shrink-0 opacity-70" />
              <span className="truncate">{props.coworkerLabel.trim()}</span>
            </span>
          )}

          {dictationBusy === t("composer.starting_transcribe") && <span className="text-meta text-accent">{dictationBusy}</span>}

          <span className="ml-auto" />

          {/* Effort / thinking sit left of the model·mic cluster so the model chip can
              sit flush against the voice button (owner ask). */}
          {!props.compact && modelsLoaded && props.sessionId && (
            <SessionModelControls sessionId={props.sessionId} model={props.model} onPickModel={props.onPickModel} />
          )}

          {/* Right cluster: model · mic · send */}
          <div className="flex min-w-0 items-center gap-0.5 shrink-0" data-testid="composer-right-cluster">
            {/* model — a quiet chip, now for the session's whole life (§17 rev 2026-07-22:
                mid-session switching shipped, so the picker stays actionable; the topbar
                subtitle still states the current model). */}
            {!props.compact && !dictation?.recording && (needsModel ? (
              <button
                className="pill model-warn chip"
                onClick={() => props.onConnectModel?.()}
                title={
                  props.wantedModels?.length
                    ? t("onmachine.composer.runs_on_models", {
                        models: props.wantedModels.map(shortModel).join(t("onmachine.list_or")),
                      })
                    : t("composer.model.connect")
                }
                aria-label={t("composer.model.none_aria")}
              >
                <span className="pill-label">{t("composer.model.none")}</span>
                <span className="model-warn-ico" aria-hidden>⚠</span>
              </button>
            ) : modelsLoaded ? (
              <Dropdown
                value={props.model}
                options={modelOptions}
                onChange={props.onModelChange}
                align="right"
                displayLabel={modelName}
                tooltip={modelTip}
                searchFrom={6}
                searchPlaceholder={t("composer.model.search")}
                testId="model-picker"
                footer={
                  props.onPickModel ? (
                    <button onClick={props.onPickModel} data-testid="model-picker-pick">
                      + {t("composer.model.pick_or_configure")}
                    </button>
                  ) : null
                }
                leading={
                  props.contextBar === true && hasUsage ? (
                    <ContextRing pct={ctxPct} label={ctxLine} testId="usage-chip" />
                  ) : null
                }
              />
            ) : (
              <button
                className="pill chip text-faint cursor-default"
                disabled
                data-testid="models-loading"
                title={t("composer.model.loading_title")}
              >
                <span className="pill-label">{t("composer.model.loading")}</span>
              </button>
            ))}

            {/* mic — immediately after model (owner call) */}
            {!props.compact && isTauri() && (
              <button
                className={
                  iconBtn +
                  (dictation?.recording ? " is-recording" : "") +
                  (dictationBusy ? " is-busy" : "") +
                  (!voiceReady && !dictation?.recording ? " is-disabled" : "")
                }
                onClick={() => void toggleDictation()}
                disabled={!!dictationBusy}
                title={
                  dictationBusy ||
                  (dictation?.recording
                    ? t("composer.voice.stop_transcribe")
                    : voiceReady
                      ? t("composer.voice.start_dictation")
                      : t("composer.voice.configure"))
                }
                aria-label={dictation?.recording ? t("composer.voice.stop_dictation") : voiceReady ? t("composer.voice.start_dictation_btn") : t("composer.voice.configure")}
                aria-disabled={!voiceReady && !dictation?.recording}
              >
                <Icon
                  name={dictation?.recording ? "stop" : "mic"}
                  size={dictation?.recording ? 14 : 17}
                  className="composer-tool-ico"
                />
              </button>
            )}

            {/* send / stop — a pending gate re-opens Send: the reply resolves it */}
            {props.running && !props.gateOpen ? (
              <button className="composer-send is-stop shrink-0" onClick={props.onInterrupt} aria-label={t("composer.stop")}>
                <svg className="composer-stop-ico" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="2.5" />
                </svg>
              </button>
            ) : (
              <button
                className={
                  "composer-send shrink-0 " +
                  (hasContent && props.connected && !dictation?.recording && !dictationBusy
                    ? "is-ready"
                    : "is-idle")
                }
                onClick={submit}
                disabled={!props.connected || !!dictation?.recording || !!dictationBusy}
                title={needsModel ? t("composer.connect_to_send") : undefined}
                aria-label={t("common.send")}
              >
                <svg
                  className="composer-send-ico"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 19.25V6.5" />
                  <path d="M6.75 11.75 12 6.5l5.25 5.25" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
      <p className="composer-disclaimer max-w-3xl mx-auto" aria-hidden="true">
        {t("composer.disclaimer")}
      </p>
      <span className="sr-only" role="status" aria-live="polite">
        {dictation?.recording ? t("composer.listening_sr", { time: recordingTime }) : dictationBusy || ""}
      </span>
    </div>
  );
}

// Context ring (OPE-42 meter, UX-048 placement): a small ring at the left of the model name
// and inside its hover card. Accent arc = context-window fill, warn color from 80%; with no
// known window (custom / Ollama models) the track renders empty. The old popover is gone —
// the hover card carries the figures.
function ContextRing({
  pct,
  size = 12,
  label,
  testId,
}: {
  pct: number | null;
  size?: number;
  label?: string;
  testId?: string;
}) {
  const color = pct !== null && pct >= 80 ? "var(--warn-ink)" : "var(--accent)";
  const fill = pct === null ? 0 : Math.max(pct, 3);
  return (
    <span
      className="relative inline-block rounded-full shrink-0"
      style={{
        width: size,
        height: size,
        // Safari 15 / WKWebView: no color-mix — use token RGB alpha for the empty track.
        background: `conic-gradient(${color} ${fill}%, rgb(var(--faint-rgb) / 0.28) 0)`,
      }}
      data-testid={testId}
      aria-label={label}
      role={label ? "img" : undefined}
    >
      <span
        className="absolute rounded-full"
        style={{ inset: Math.max(2, Math.round(size / 7)), background: "var(--tip-hole, var(--panel))" }}
        aria-hidden="true"
      />
    </span>
  );
}

// The composer's Mode menu (§22): a quiet "Mode ⌄" chip opening the five permission options with
// the current one marked, plus — when the session supports it — the "Send approvals to Inbox"
// toggle at the bottom (the old standalone InboxControl, folded in).
function ModeMenu({
  mode,
  onModeChange,
  unattended,
  onUnattendedChange,
  attendance,
  onAutoAnswerChange,
  reviewerPaused,
}: {
  mode: string;
  onModeChange: (mode: string) => void;
  unattended?: boolean;
  onUnattendedChange?: (on: boolean) => void;
  attendance?: "attended" | "inbox" | "auto";
  onAutoAnswerChange?: (on: boolean) => void;
  reviewerPaused?: boolean;
}) {
  // A session saved under the legacy "auto" spelling is the same mode as the picker's
  // "bypass-approvals" entry: compare on the canonical value so its tick shows.
  const canonical = canonicalMode(mode);
  const inboxOn = attendance ? attendance === "inbox" : !!unattended;
  const autoOn = attendance === "auto";
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // The Auto-Approve entry is gated on the server flag. Fetch once on first open; a session
  // already IN auto-approve mode always shows its own entry so the current mode is legible
  // even if the flag was later turned off.
  const [autoApproveEnabled, setAutoApproveEnabled] = useState(false);
  useEffect(() => {
    if (!open) return;
    getSettings()
      .then((s) => setAutoApproveEnabled(s.auto_approve === true))
      .catch(() => {});
  }, [open]);
  const options = PERMISSION_OPTIONS.filter(
    (o) => !o.gated || autoApproveEnabled || o.value === canonical,
  );
  const current = PERMISSION_OPTIONS.find((o) => o.value === canonical);
  // Status-colored permission chip (cabin restyle): bypass reads hot; ask/auto stay quieter.
  const tone =
    canonical === "bypass-approvals"
      ? "bypass"
      : canonical === "auto-approve"
        ? "auto"
        : canonical === "discuss"
          ? "discuss"
          : "ask";
  const modeIcon: "warning" | "shield" = current?.caution || tone === "bypass" ? "warning" : "shield";
  return (
    <div className="relative">
      {/* Names the CHOSEN mode (owner ask 2026-07-11): "Ask for approval ⌄", not a generic
          "Mode ⌄". Cabin restyle wraps it as a tinted chip so risk level is glanceable. */}
      <button
        className={"mode-chip mode-chip--" + tone + " shrink-0"}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("composer.mode_label")}
        data-testid="mode-chip"
        title={
          `${t("composer.mode_label")}: ${current ? t(current.label) : mode}` +
          (reviewerPaused && mode === "auto-approve" ? " · " + t("composer.reviewer_paused_tip") : "") +
          (unattended ? " · " + t("composer.approvals_to_inbox") : "")
        }
      >
        <Icon name={modeIcon} size={13} className="mode-chip-ico shrink-0" />
        <span className="mode-chip-label">{current ? t(current.label) : mode}</span>
        {reviewerPaused && mode === "auto-approve" && (
          <span className="mode-chip-paused" data-testid="mode-paused">· {t("composer.paused")}</span>
        )}
        <Icon name="chevronDown" size={11} className="mode-chip-caret" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div
            className="absolute z-40 bottom-full mb-1 left-0 w-[260px] rounded-xl border border-line bg-panel shadow-2xl p-1.5"
            role="menu"
            data-testid="mode-menu"
          >
            {options.map((o) => (
              <button
                key={o.value}
                className="w-full flex flex-col items-start px-2.5 py-1.5 rounded-lg text-left hover:bg-paper"
                onClick={() => {
                  onModeChange(o.value);
                  setOpen(false);
                }}
              >
                <span
                  className={
                    "flex items-center text-ui " +
                    (o.value === canonical ? "font-medium text-accent" : "text-ink")
                  }
                >
                  {o.caution && (
                    <Icon name="warning" size={13} className="mr-1.5 shrink-0 text-warnInk" />
                  )}
                  {t(o.label)}
                  {o.value === canonical && <span className="ml-1.5">✓</span>}
                </span>
                <span className="text-label text-faint leading-snug">{t(o.description ?? "")}</span>
              </button>
            ))}
            {onUnattendedChange && (
              <>
                <div className="my-1 border-t border-line" />
                <div className="flex items-center gap-2 px-2.5 py-1.5">
                  <span className="flex-1 min-w-0">
                    <span className="block text-ui text-ink">{t("composer.approvals_to_inbox")}</span>
                    <span className="block text-label text-faint leading-snug">
                      {t("composer.approvals_to_inbox_help")}
                    </span>
                  </span>
                  <Toggle
                    checked={inboxOn}
                    onChange={onUnattendedChange}
                    title={t("composer.send_approvals_to_inbox")}
                  />
                </div>
              </>
            )}
            {onAutoAnswerChange && (
              <div className="flex items-center gap-2 px-2.5 py-1.5" data-testid="auto-answer-row">
                <span className="flex-1 min-w-0">
                  <span className="block text-ui text-ink">{t("composer.answer_for_me")}</span>
                  <span className="block text-label text-faint leading-snug">
                    {t("composer.answer_for_me_help")}
                  </span>
                </span>
                <Toggle
                  checked={autoOn}
                  onChange={onAutoAnswerChange}
                  title={t("composer.answer_for_me")}
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// A row in the "+" attach menu.
function attachItem(icon: "image" | "file" | "fileCode", label: string, onClick: () => void) {
  return (
    <button
      className="w-full flex items-center gap-2.5 px-3 py-1.5 text-ui text-left hover:bg-paper"
      onClick={onClick}
    >
      <Icon name={icon} size={15} className="shrink-0 text-muted" /> {label}
    </button>
  );
}

// UX-056: beside the model, this session's reasoning effort (a grey pill showing the
// level; click for a slider over the model's own levels) and thinking switch (a brain;
// click to flip). Each appears only when the model has it — the server says which
// (providers/model_controls.py). The model's default is a tick on the track and
// "Default" under its name; a session that differs gets a small dot and a Reset.
// No accent colour here: the composer stays muted.
function SessionModelControls({
  sessionId,
  model,
  onPickModel,
}: {
  sessionId: string;
  model: string;
  onPickModel?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [controls, setControls] = useState<ModelControls | null>(null);
  const [thinking, setThinking] = useState<boolean | null>(null);
  const [effort, setEffort] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    setControls(null);
    getSessionModelSettings(sessionId, model)
      .then((s) => {
        if (!live) return;
        setControls(s.controls || null);
        setThinking(s.thinking ?? null);
        setEffort(s.reasoning_effort ?? null);
      })
      .catch(() => live && setControls(null));
    return () => {
      live = false;
    };
  }, [sessionId, model]);
  const apply = (values: { thinking?: boolean | null; reasoning_effort?: string | null }) =>
    setSessionModelSettings(sessionId, values).then((r) => {
      if (!r.ok) return;
      setThinking(r.thinking ?? null);
      setEffort(r.reasoning_effort ?? null);
    });
  if (!controls) return null;
  const think = controls.thinking.support === "supported" ? controls.thinking : null;
  const reason = controls.reasoning.support === "supported" && (controls.reasoning.levels || []).length ? controls.reasoning : null;
  if (!think && !reason) return null;
  const levels = reason?.levels || [];
  const label = (lvl: string) => t(`composer.model.effort_${lvl}`, { defaultValue: lvl });

  const thinkOn = thinking ?? !!think?.default;
  const thinkChanged = thinking !== null && thinking !== !!think?.default;
  const level = effort ?? reason?.default ?? levels[0];
  const effortChanged = effort !== null && effort !== reason?.default;
  const at = Math.max(0, levels.indexOf(level));
  // While dragging, the thumb follows the pointer's nearest level; it saves on release.
  const shown = drag ?? at;
  // The first and last levels sit at the very ends of the track: the thumb (30px, 3px
  // inset) touches the edge there. A stop's centre is 18px in from each end at most.
  const frac = (i: number) => (levels.length > 1 ? i / (levels.length - 1) : 0.5);
  const centre = (i: number) => `calc(18px + (100% - 36px) * ${frac(i)})`;
  const choose = (i: number) => {
    const lvl = levels[Math.max(0, Math.min(levels.length - 1, i))];
    if (!lvl || lvl === level) return;
    const value = lvl === reason?.default ? null : lvl;
    // Show the new level at once, so the thumb stays where it was let go of instead of
    // sliding back to the old level until the server answers.
    setEffort(value);
    apply({ reasoning_effort: value });
  };
  // More than three levels crowd the row: name the ends, the current level and the
  // default; the rest show when the pointer is over their stop.
  const named = (i: number) =>
    levels.length <= 3 || i === 0 || i === levels.length - 1 || i === shown || levels[i] === reason?.default;
  const nearest = (clientX: number, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const f = (clientX - r.left - 18) / Math.max(1, r.width - 36);
    return Math.max(0, Math.min(levels.length - 1, Math.round(f * (levels.length - 1))));
  };
  const dot = <span className="w-[5px] h-[5px] rounded-full bg-muted" aria-hidden />;

  return (
    <>
      {reason && (
        <div className="relative shrink-0">
          <button
            className={"inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-meta text-ink " + (open ? "bg-lineStrong/60" : "bg-paper hover:bg-line")}
            title={t("composer.model.effort_label")}
            onClick={() => setOpen((v) => !v)}
            data-testid="effort-pill"
          >
            {effortChanged && dot}
            {label(level)}
          </button>
          {open && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
              <div className="absolute z-40 bottom-full mb-2 right-0 w-[340px] rounded-2xl border border-line bg-panel shadow-2xl px-[18px] pt-4 pb-3" data-testid="effort-menu">
                <div className="flex items-baseline gap-2 text-ui">
                  <span className="text-faint">{t("composer.model.effort_label")}</span>
                  <span className="font-semibold">{label(levels[shown] || level)}</span>
                  {effortChanged && (
                    <button className="ml-auto text-meta text-muted underline underline-offset-2 hover:text-ink" onClick={() => apply({ reasoning_effort: null })} data-testid="effort-reset">
                      {t("composer.model.reset_to", { level: label(reason.default || "") })}
                    </button>
                  )}
                </div>
                <div className="flex justify-between text-meta text-faint mt-3.5 mb-1.5">
                  <span>{t("composer.model.faster")}</span>
                  <span>{t("composer.model.smarter")}</span>
                </div>
                <div
                  className="relative h-[34px] rounded-[10px] bg-paper cursor-pointer touch-none outline-none focus-visible:ring-1 focus-visible:ring-lineStrong"
                  role="slider"
                  tabIndex={0}
                  aria-label={t("composer.model.effort_label")}
                  aria-valuemin={0}
                  aria-valuemax={levels.length - 1}
                  aria-valuenow={shown}
                  aria-valuetext={label(levels[shown])}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDrag(nearest(e.clientX, e.currentTarget));
                  }}
                  onPointerMove={(e) => {
                    const i = nearest(e.clientX, e.currentTarget);
                    if (drag !== null) setDrag(i);
                    setHover(i);
                  }}
                  onPointerLeave={() => setHover(null)}
                  onPointerUp={(e) => {
                    const i = nearest(e.clientX, e.currentTarget);
                    setDrag(null);
                    choose(i);
                  }}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(e) => {
                    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
                    if (step) choose(at + step);
                    else if (e.key === "Home") choose(0);
                    else if (e.key === "End") choose(levels.length - 1);
                    else return;
                    e.preventDefault();
                  }}
                  data-testid="effort-slider"
                >
                  <div className="absolute inset-y-0 left-0 rounded-[10px] bg-lineStrong" style={{ width: `calc(${centre(shown)} + 15px)` }} />
                  {levels.map((lvl, i) =>
                    i === shown ? null : lvl === reason.default ? (
                      <span key={lvl} className="absolute top-1/2 w-[2px] h-3 -mt-1.5 -ml-px rounded-sm bg-muted" style={{ left: centre(i) }} />
                    ) : (
                      <span key={lvl} className="absolute top-1/2 w-1 h-1 -mt-0.5 -ml-0.5 rounded-full bg-faint" style={{ left: centre(i) }} />
                    ),
                  )}
                  <span
                    className={"absolute top-[3px] w-[30px] h-[28px] -ml-[15px] rounded-[9px] bg-panel shadow pointer-events-none " + (drag === null ? "transition-[left]" : "")}
                    style={{ left: centre(shown) }}
                    data-testid="effort-thumb"
                  />
                </div>
                <div className="relative h-[34px] text-[12px] text-faint">
                  {levels.map((lvl, i) => (
                    <span
                      key={lvl}
                      className={
                        "absolute top-1.5 -translate-x-1/2 whitespace-nowrap text-center transition-opacity " +
                        (i === shown ? "text-ink font-semibold " : "") +
                        (named(i) || i === hover ? "opacity-100" : "opacity-0")
                      }
                      style={{ left: centre(i) }}
                    >
                      {label(lvl)}
                      {lvl === reason.default && <small className="block text-[10.5px] font-normal text-muted">{t("composer.model.default")}</small>}
                    </span>
                  ))}
                </div>
                {onPickModel && (
                  <div className="flex justify-end mt-2.5 text-meta">
                    <button className="text-muted hover:text-ink" onClick={() => { setOpen(false); onPickModel(); }}>
                      {t("composer.model.model_defaults")}
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {think && (
        <button
          className={"relative w-7 h-7 grid place-items-center rounded-md hover:bg-paper shrink-0 " + (thinkOn ? "text-ink" : "text-faint")}
          title={t(thinkOn ? "composer.model.thinking_on" : "composer.model.thinking_off") + (thinkChanged ? "" : ` · ${t("composer.model.default")}`)}
          aria-label={t("composer.model.thinking_label")}
          aria-pressed={thinkOn}
          onClick={() => {
            const next = !thinkOn;
            apply({ thinking: next === !!think.default ? null : next });
          }}
          data-testid="thinking-toggle"
        >
          <Icon name="brain" size={16} />
          {!thinkOn && <span className="absolute w-[18px] h-[1.6px] bg-faint rotate-[-45deg] rounded-sm" aria-hidden />}
          {thinkChanged && <span className="absolute top-[3px] right-[3px] w-[5px] h-[5px] rounded-full bg-muted" aria-hidden />}
        </button>
      )}
    </>
  );
}
