import {
  memo,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Components,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { readArtifact, revealArtifact } from "../api";
import { isTauri, saveFileAs } from "../tauri";
import { TaskChip } from "./TaskChip";
import { Icon, type IconName } from "./Icon";

// §34 (UX-016): the agent ends a deliverable turn with plain markdown —
// [Title](artifact:relative/path) — and the renderer turns it into a chip that opens the
// artifact viewer in place. Plumbing is a window event (the viewer lives in RightRail;
// this component renders deep inside the transcript): RightRail resolves the path against
// the session's artifact list, App un-hides the rail.
export const OPEN_ARTIFACT_EVENT = "ocw-open-artifact";
/** Add a file/image path into the composer as an inline chip (image context menu). */
export const ADD_TO_COMPOSER_EVENT = "ocw-add-to-composer";

// Path hints for auto-pill of inline `path` code (WorkBuddy-style).
type PathHint = { path: string; abs?: string; name?: string };
const pathHints = new Map<string, PathHint>();
let pathHintsVersion = 0;
const pathHintListeners = new Set<() => void>();
/** Session used to fetch image bytes for art-chip hover preview when abs path is unavailable. */
let artifactPreviewSessionId = "";

/** Cross-remount preview URLs so switching back to a chat does not flash grey placeholders. */
const PREVIEW_CACHE_MAX = 96;
const imagePreviewCache = new Map<string, string>();
const imagePreviewInflight = new Map<string, Promise<string | null>>();

function previewCacheKey(sessionId: string, path: string): string {
  return `${sessionId}\0${path}`;
}

function touchPreviewCache(key: string, url: string): void {
  if (imagePreviewCache.has(key)) imagePreviewCache.delete(key);
  imagePreviewCache.set(key, url);
  while (imagePreviewCache.size > PREVIEW_CACHE_MAX) {
    const oldest = imagePreviewCache.keys().next().value;
    if (oldest === undefined) break;
    imagePreviewCache.delete(oldest);
  }
}

function getCachedImagePreview(path: string): string | null {
  const sid = artifactPreviewSessionId;
  if (sid) {
    const exact = imagePreviewCache.get(previewCacheKey(sid, path));
    if (exact) {
      touchPreviewCache(previewCacheKey(sid, path), exact);
      return exact;
    }
  }
  // Remount can race ahead of setArtifactPathHints(sessionId); fall back by path suffix.
  const suffix = `\0${path}`;
  for (const [k, v] of imagePreviewCache) {
    if (k.endsWith(suffix)) {
      if (sid) touchPreviewCache(previewCacheKey(sid, path), v);
      return v;
    }
  }
  return null;
}

function setCachedImagePreview(path: string, url: string, sessionId = artifactPreviewSessionId): void {
  if (!url || !path) return;
  const sid = sessionId || "_";
  touchPreviewCache(previewCacheKey(sid, path), url);
}

/** Test helper: drop cached thumbnails between cases. */
export function clearImagePreviewCache(): void {
  imagePreviewCache.clear();
  imagePreviewInflight.clear();
}

/** Stamp the active session id before artifact list returns — keeps cache keys aligned on switch. */
export function setArtifactPreviewSession(sessionId: string): void {
  artifactPreviewSessionId = sessionId || "";
}

export function setArtifactPathHints(
  list: { path: string; abs_path?: string; name?: string }[],
  sessionId?: string,
): void {
  pathHints.clear();
  if (sessionId !== undefined) artifactPreviewSessionId = sessionId || "";
  for (const a of list) {
    const hint: PathHint = {
      path: a.path,
      abs: a.abs_path || undefined,
      name: a.name || a.path.split(/[\\/]/).pop() || a.path,
    };
    const keys = [a.path, a.abs_path, a.name, a.path.split(/[\\/]/).pop()].filter(Boolean) as string[];
    for (const k of keys) pathHints.set(k, hint);
  }
  pathHintsVersion += 1;
  pathHintListeners.forEach((l) => l());
}

function localImageSrc(absPath: string): string | null {
  const trimmed = (absPath || "").trim();
  if (!trimmed) return null;
  const convert = (globalThis as { __TAURI__?: { core?: { convertFileSrc?: (p: string) => string } } })
    .__TAURI__?.core?.convertFileSrc;
  if (typeof convert === "function") return convert(trimmed);
  if (trimmed.startsWith("/")) return `file://${encodeURI(trimmed)}`;
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return `file:///${encodeURI(trimmed.replace(/\\/g, "/"))}`;
  return null;
}

function subscribePathHints(cb: () => void) {
  pathHintListeners.add(cb);
  return () => {
    pathHintListeners.delete(cb);
  };
}
function pathHintsSnapshot() {
  return pathHintsVersion;
}

function lookupHint(raw: string): PathHint | undefined {
  const direct = pathHints.get(raw);
  if (direct) return direct;
  const base = raw.split(/[\\/]/).pop();
  if (base) {
    const byName = pathHints.get(base);
    if (byName) return byName;
  }
  for (const [k, h] of pathHints) {
    if (raw.endsWith("/" + k) || raw.endsWith("\\" + k) || raw.endsWith(k)) return h;
    if (h.abs && (raw === h.abs || h.abs.endsWith(raw) || raw.endsWith(h.abs))) return h;
  }
  return undefined;
}

/** Strip trailing sentence punctuation models often leave on path code spans. */
function cleanPathText(text: string): string {
  return text.trim().replace(/[，。；;,.!！？?）)\]]+$/g, "");
}

// Absolute or home-relative path that looks like a deliverable file (not a bare command).
const ABS_FILE_RE =
  /^(?:~|\/|[A-Za-z]:[\\/])[^\n\r*]+\.(?:html?|pdf|md|csv|xlsx?|pptx?|docx?|json|png|jpe?g|gif|webp|svg|py|ts|tsx|js|jsx|css|txt|zip)$/i;

function resolveAbsPath(decodedPath: string): string | undefined {
  return lookupHint(decodedPath)?.abs;
}

function matchInlineFilePath(text: string): { path: string; title: string; tip: string } | null {
  const raw = cleanPathText(text);
  if (!raw || raw.length < 3 || raw.includes("\n")) return null;
  const hint = lookupHint(raw);
  if (hint) {
    const title = hint.name || hint.path.split(/[\\/]/).pop() || hint.path;
    return { path: hint.path, title, tip: hint.abs || hint.path };
  }
  if (ABS_FILE_RE.test(raw)) {
    const title = raw.split(/[\\/]/).pop() || raw;
    return { path: raw, title, tip: raw };
  }
  return null;
}

// Seventeenth pass: the lead mentions the board ONCE — [Board · 5 items](board:) — and the
// chip opens the drawer on its Board section. Same event plumbing as artifact chips: App
// un-hides the rail and bumps the key that expands the section.
export const OPEN_BOARD_EVENT = "ocw-open-board";

function BoardChip({ label }: { label: string }) {
  return (
    <button
      className="boardlink-chip"
      data-testid="board-chip"
      title="Open the board"
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_BOARD_EVENT))}
    >
      <Icon name="table" size={12} />
      <span>{label || "Board"}</span>
    </button>
  );
}

function artifactKind(path: string): "html" | "code" | "image" | "file" {
  const ext = (path.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return "image";
  if (["html", "htm"].includes(ext)) return "html";
  if (["py", "js", "ts", "tsx", "jsx", "json", "sh", "css", "md"].includes(ext)) return "code";
  return "file";
}

function resolveImagePreviewUrl(decodedPath: string): string | null {
  const abs = resolveAbsPath(decodedPath) || (/^(?:\/|[A-Za-z]:[\\/])/.test(decodedPath) ? decodedPath : "");
  return abs ? localImageSrc(abs) : null;
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename || "image.png";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function bytesFromUrl(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

type CtxPos = { x: number; y: number };

function isDurablePreviewUrl(url: string | null | undefined): boolean {
  // data: URLs from readArtifact are reliable in the webview. asset:/file: via
  // convertFileSrc often 404 outside Tauri asset scope (broken "?" icon).
  return !!url && url.startsWith("data:");
}

function ImageArtifactCard({
  decodedPath,
  label,
}: {
  decodedPath: string;
  label: string;
}) {
  const { t } = useTranslation();
  useSyncExternalStore(subscribePathHints, pathHintsSnapshot, pathHintsSnapshot);
  const [previewUrl, setPreviewUrl] = useState<string | null>(
    () => getCachedImagePreview(decodedPath) || resolveImagePreviewUrl(decodedPath),
  );
  const [menu, setMenu] = useState<CtxPos | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const loadGen = useRef(0);
  const absPath = resolveAbsPath(decodedPath) || (/^(?:\/|[A-Za-z]:[\\/])/.test(decodedPath) ? decodedPath : "");
  const copyTarget = absPath || decodedPath;

  const fetchPreviewViaApi = () => {
    const sid = artifactPreviewSessionId;
    if (!sid) return Promise.resolve(null as string | null);
    const key = previewCacheKey(sid, decodedPath);
    let pending = imagePreviewInflight.get(key);
    if (!pending) {
      pending = readArtifact(sid, decodedPath)
        .then((content) => {
          const url = content?.data_url || null;
          if (url) setCachedImagePreview(decodedPath, url, sid);
          return url;
        })
        .catch(() => null)
        .finally(() => {
          imagePreviewInflight.delete(key);
        });
      imagePreviewInflight.set(key, pending);
    }
    return pending;
  };

  useEffect(() => {
    const cached = getCachedImagePreview(decodedPath);
    if (isDurablePreviewUrl(cached)) {
      setPreviewUrl(cached);
      return;
    }
    // Optimistic local URL for fast paint — if it fails, onError falls back to API.
    const local = resolveImagePreviewUrl(decodedPath);
    if (local) setPreviewUrl(local);
    else setPreviewUrl(null);

    const gen = ++loadGen.current;
    let cancelled = false;
    // Always fetch a durable data: URL so chips work when asset/file protocol is blocked.
    void fetchPreviewViaApi().then((url) => {
      if (cancelled || gen !== loadGen.current || !url) return;
      setPreviewUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [decodedPath, pathHintsVersion]);

  const onPreviewError = () => {
    const cached = getCachedImagePreview(decodedPath);
    if (isDurablePreviewUrl(cached)) {
      setPreviewUrl(cached);
      return;
    }
    setPreviewUrl(null);
    const gen = ++loadGen.current;
    void fetchPreviewViaApi().then((url) => {
      if (gen !== loadGen.current || !url) return;
      setPreviewUrl(url);
    });
  };

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    const onScroll = () => setMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu]);

  const openViewer = () =>
    window.dispatchEvent(
      new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path: decodedPath } }),
    );

  const closeMenu = () => setMenu(null);

  const runReveal = (mode: "reveal" | "open") => {
    const sid = artifactPreviewSessionId;
    if (sid) void revealArtifact(sid, decodedPath, mode);
    closeMenu();
  };

  const addToChat = () => {
    window.dispatchEvent(
      new CustomEvent(ADD_TO_COMPOSER_EVENT, {
        detail: { path: decodedPath, absPath: absPath || undefined, name: label },
      }),
    );
    closeMenu();
  };

  const copyPath = () => {
    void navigator.clipboard?.writeText(copyTarget).catch(() => {});
    closeMenu();
  };

  const saveAs = async () => {
    closeMenu();
    const filename = label || decodedPath.split(/[\\/]/).pop() || "image.png";
    // Desktop: native Save dialog (webview blocks <a download>).
    if (isTauri()) {
      const abs =
        absPath && (absPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(absPath)) ? absPath : "";
      if (abs) {
        await saveFileAs({ defaultName: filename, sourcePath: abs });
        return;
      }
      let bytes: Uint8Array | null = null;
      if (previewUrl) bytes = await bytesFromUrl(previewUrl);
      if (!bytes) {
        const sid = artifactPreviewSessionId;
        if (sid) {
          try {
            const content = await readArtifact(sid, decodedPath);
            if (content?.data_url) bytes = await bytesFromUrl(content.data_url);
          } catch {
            /* ignore */
          }
        }
      }
      if (bytes) await saveFileAs({ defaultName: filename, data: bytes });
      return;
    }
    // Browser fallback.
    if (previewUrl?.startsWith("data:")) {
      downloadDataUrl(previewUrl, filename);
      return;
    }
    if (previewUrl) {
      downloadDataUrl(previewUrl, filename);
      return;
    }
    const sid = artifactPreviewSessionId;
    if (!sid) return;
    try {
      const content = await readArtifact(sid, decodedPath);
      if (content?.data_url) downloadDataUrl(content.data_url, filename);
    } catch {
      /* ignore */
    }
  };

  const items: { key: string; icon: IconName; label: string; onClick: () => void; sepAfter?: boolean }[] = [
    {
      key: "folder",
      icon: "folder",
      label: t("transcript.image_menu.open_folder"),
      onClick: () => runReveal("reveal"),
    },
    {
      key: "open",
      icon: "panelOpen",
      label: t("transcript.image_menu.open_default"),
      onClick: () => runReveal("open"),
      sepAfter: true,
    },
    {
      key: "chat",
      icon: "chat",
      label: t("transcript.image_menu.add_to_chat"),
      onClick: addToChat,
    },
    {
      key: "copy",
      icon: "copy",
      label: t("transcript.image_menu.copy_path"),
      onClick: copyPath,
      sepAfter: true,
    },
    {
      key: "save",
      icon: "save",
      label: t("transcript.image_menu.save_as"),
      onClick: () => void saveAs(),
    },
  ];

  // Keep the menu on-screen when opened near the right/bottom edge.
  const menuStyle = menu
    ? {
        left: Math.min(menu.x, window.innerWidth - 220),
        top: Math.min(menu.y, window.innerHeight - 220),
      }
    : undefined;

  return (
    <>
      {/* span (not div): react-markdown often nests chips inside <p>. */}
      <span
        className="art-chip is-image art-image-card"
        data-testid="artifact-chip"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <button type="button" className="art-image-hit" onClick={openViewer}>
          <span className={"art-image-thumb" + (previewUrl ? " has-src" : "")} aria-hidden>
            {previewUrl ? (
              <img src={previewUrl} alt="" onError={onPreviewError} />
            ) : (
              <span className="art-image-thumb-ph">
                <Icon name="image" size={22} />
              </span>
            )}
          </span>
          <span className="art-image-meta">
            <span className="art-chip-ico" aria-hidden>
              <Icon name="image" size={13} />
            </span>
            <span className="art-chip-name">{label}</span>
          </span>
        </button>
      </span>
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="art-ctx-menu"
            role="menu"
            data-testid="artifact-image-menu"
            style={menuStyle}
          >
            {items.map((it) => (
              <span key={it.key} className="art-ctx-block">
                <button type="button" role="menuitem" className="art-ctx-item" onClick={it.onClick}>
                  <Icon name={it.icon} size={15} />
                  <span>{it.label}</span>
                </button>
                {it.sepAfter ? <span className="art-ctx-sep" role="separator" /> : null}
              </span>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

function ArtifactChip({ path, title, tip }: { path: string; title: string; tip?: string }) {
  useSyncExternalStore(subscribePathHints, pathHintsSnapshot, pathHintsSnapshot);
  let decodedPath = path;
  try {
    decodedPath = decodeURIComponent(path);
  } catch {
    // Literal percent signs are valid in filenames even when they are not URL encoding.
  }
  const file = decodedPath.split(/[\\/]/).pop() || decodedPath;
  // WorkBuddy-style inline pill: icon + one label (prefer link text, else filename).
  const label = (title || "").trim() || file;
  const kind = artifactKind(decodedPath);
  const isImage = kind === "image";
  // Same dark hover tip as composer/attach chips — never the native browser title.
  const hoverTip = isImage ? "" : tip || resolveAbsPath(decodedPath) || decodedPath;

  const open = () =>
    window.dispatchEvent(
      new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path: decodedPath } }),
    );

  if (isImage) {
    return <ImageArtifactCard decodedPath={decodedPath} label={label} />;
  }

  return (
    <button
      type="button"
      className={"art-chip is-" + kind}
      data-testid="artifact-chip"
      onClick={open}
    >
      <span className="art-chip-ico" aria-hidden>
        <Icon name={kind === "code" || kind === "html" ? "fileCode" : "file"} size={13} />
      </span>
      <span className="art-chip-name">{label}</span>
      {hoverTip ? <span className="chip-path-tip">{hoverTip}</span> : null}
    </button>
  );
}

/** Inline `code` that is really a file path → pill; fenced blocks stay code. */
function InlineOrFileCode({
  className,
  children,
  ...props
}: {
  className?: string;
  children?: ReactNode;
}) {
  useSyncExternalStore(subscribePathHints, pathHintsSnapshot, pathHintsSnapshot);
  const text = String(children ?? "").replace(/\n$/, "");
  // Fenced blocks get a language class (language-xxx); bare inline code does not.
  if (!className) {
    const hit = matchInlineFilePath(text);
    if (hit) return <ArtifactChip path={hit.path} title={hit.title} tip={hit.tip} />;
  }
  return (
    <code className={className} {...props}>
      {children}
    </code>
  );
}

// Hoisted so stream re-renders of parent do not recreate remark/plugin identity and force
// every historical Markdown bubble to re-parse.
const REMARK_PLUGINS = [remarkGfm];
const MD_URL_TRANSFORM = (url: string) =>
  url.startsWith("task:") || url.startsWith("artifact:") || url.startsWith("board:")
    ? url
    : defaultUrlTransform(url);
const MD_COMPONENTS: Components = {
  a: ({ node: _n, href, children, ...props }) => {
    if (href?.startsWith("task:")) return <TaskChip id={href.slice(5)}>{children}</TaskChip>;
    if (href?.startsWith("artifact:")) {
      const title = Array.isArray(children) ? children.join("") : String(children ?? "");
      return <ArtifactChip path={href.slice("artifact:".length)} title={title} />;
    }
    if (href?.startsWith("board:")) {
      const label = Array.isArray(children) ? children.join("") : String(children ?? "");
      return <BoardChip label={label} />;
    }
    return (
      <a href={href} {...props} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
  code: InlineOrFileCode as Components["code"],
};

// Assistant messages rendered as GitHub-flavored markdown (headings, lists, tables, code,
// links). Links open externally — never navigate the app shell — except artifact: links,
// which open the session's artifact viewer. Inline path code that matches session artifacts
// (or looks like an absolute file path) also becomes a pill.
function MarkdownInner({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} urlTransform={MD_URL_TRANSFORM} components={MD_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownInner);
Markdown.displayName = "Markdown";
