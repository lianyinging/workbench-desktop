// File cards above a turn footer when the session has produced artifacts (ref layout:
// icon · name · size on the left; more / open / primary CTA on the right; "view all" link).

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { revealArtifact, type ArtifactInfo } from "../api";
import { OPEN_ARTIFACT_EVENT } from "./Markdown";
import { Icon, type IconName } from "./Icon";

const PREVIEW_LIMIT = 3;

function kindIcon(kind: string): IconName {
  if (kind === "image") return "image";
  if (kind === "html" || kind === "code") return "fileCode";
  if (kind === "csv" || kind === "sheet") return "table";
  return "file";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function openArtifact(path: string) {
  window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path } }));
}

function ArtifactCard({
  sessionId,
  artifact,
}: {
  sessionId: string;
  artifact: ArtifactInfo;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const size = formatBytes(artifact.size);

  useEffect(() => {
    if (!menuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [menuOpen]);

  const copyPath = () => {
    navigator.clipboard?.writeText(artifact.abs_path || artifact.path).catch(() => {});
    setMenuOpen(false);
  };

  return (
    <div className="turn-art-card" data-testid="turn-artifact-card">
      <button
        type="button"
        className="turn-art-main"
        onClick={() => openArtifact(artifact.path)}
        title={artifact.path}
      >
        <span className={"turn-art-ico is-" + (artifact.kind || "file")} aria-hidden>
          <Icon name={kindIcon(artifact.kind)} size={18} />
        </span>
        <span className="turn-art-meta">
          <span className="turn-art-name">{artifact.name}</span>
          {size && <span className="turn-art-size">{size}</span>}
        </span>
      </button>
      <div className="turn-art-actions">
        <div className="turn-art-menu-wrap" ref={menuRef}>
          <button
            type="button"
            className="turn-art-ico-btn"
            data-testid="turn-artifact-more"
            aria-label={t("rail.more_actions")}
            data-tip={t("rail.more")}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <Icon name="moreHorizontal" size={16} />
          </button>
          {menuOpen && (
            <div className="turn-art-menu" role="menu">
              <button type="button" role="menuitem" onClick={copyPath}>
                <Icon name="copy" size={14} />
                {t("rail.copy_path")}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void revealArtifact(sessionId, artifact.path, "reveal");
                  setMenuOpen(false);
                }}
              >
                <Icon name="folder" size={14} />
                {t("rail.reveal_in_finder")}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void revealArtifact(sessionId, artifact.path, "open");
                  setMenuOpen(false);
                }}
              >
                <Icon name="panelOpen" size={14} />
                {t("rail.open_in_default")}
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          className="turn-art-ico-btn"
          data-testid="turn-artifact-expand"
          aria-label={t("rail.open")}
          data-tip={t("rail.open")}
          onClick={() => openArtifact(artifact.path)}
        >
          <Icon name="panelOpen" size={16} />
        </button>
        <button
          type="button"
          className="turn-art-share"
          data-testid="turn-artifact-open"
          onClick={() => openArtifact(artifact.path)}
        >
          <Icon name="panelOpen" size={14} />
          <span>{t("transcript.artifact_open")}</span>
        </button>
      </div>
    </div>
  );
}

/** Paths the answer handed off via `[…](artifact:…)` — the turn's declared deliverables. */
function linkedArtifactPaths(answerText?: string): Set<string> {
  const out = new Set<string>();
  if (!answerText) return out;
  const re = /\]\(\s*artifact:([^)\s]+)\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(answerText))) {
    let p = m[1];
    try {
      p = decodeURIComponent(p);
    } catch {
      /* keep raw */
    }
    out.add(p);
    const base = p.split(/[\\/]/).pop();
    if (base) out.add(base);
  }
  return out;
}

function isLinkedInAnswer(a: ArtifactInfo, linked: Set<string>): boolean {
  if (linked.has(a.path) || linked.has(a.name)) return true;
  for (const p of linked) {
    if (a.path === p || a.path.endsWith("/" + p) || a.name === p) return true;
  }
  return false;
}

export function TurnArtifacts({
  sessionId,
  artifacts,
  onViewAll,
  answerText,
}: {
  sessionId: string;
  artifacts: ArtifactInfo[];
  onViewAll?: () => void;
  /** Final answer text — content cards only list files linked via artifact: here. */
  answerText?: string;
}) {
  const { t } = useTranslation();
  if (!artifacts.length) return null;

  const linked = linkedArtifactPaths(answerText);
  // Content-area cards = final workspace handoffs only (named in the answer).
  // Unlinked scratch dumps (MCP/tool intermediates like tx_quote_raw.txt) must not
  // appear as big cards — they stay in the Artifacts rail if the API still lists them.
  const sorted = [...artifacts].sort((a, b) => (b.modified_at || 0) - (a.modified_at || 0));
  const deliverables = sorted.filter((a) => isLinkedInAnswer(a, linked));
  const cards = deliverables.slice(0, PREVIEW_LIMIT);
  if (!cards.length) return null;

  return (
    <div className="turn-artifacts" data-testid="turn-artifacts">
      {cards.map((a) => (
        <ArtifactCard key={a.path} sessionId={sessionId} artifact={a} />
      ))}
      <button
        type="button"
        className="turn-art-all"
        data-testid="turn-artifacts-all"
        onClick={() => {
          if (onViewAll) onViewAll();
          else openArtifact(cards[0].path);
        }}
      >
        {t("transcript.view_all_artifacts", { count: deliverables.length })}
        <Icon name="chevronRight" size={14} />
      </button>
    </div>
  );
}
