import type { Attachment } from "./types";

const MAX_BYTES = 10 * 1024 * 1024; // skip files larger than ~10MB
const TEXT_RE =
  /\.(txt|md|markdown|csv|tsv|json|ya?ml|log|ini|toml|py|js|ts|tsx|jsx|rs|go|java|c|h|cpp|sh|html?|css|sql|xml)$/i;

// Read a File into an Attachment (image/PDF → data URL, text → inline text). Returns null for
// unsupported types or oversized files. Shared by the composer and the session start panel.
export const isPdfFile = (file: File) =>
  file.type === "application/pdf" || /\.pdf$/i.test(file.name);

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|svg)$/i;

/** True for a path/name that looks like a raster/vector image. */
export function isImagePath(path: string): boolean {
  return IMAGE_EXT_RE.test((path || "").trim());
}

/** True when this File should be inlined as vision media (not a path-only @ chip). */
export function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || isImagePath(file.name);
}

/** Absolute path when the host (Tauri/WKWebView) exposes it on the File object. */
export function fileAbsPath(file: File): string | undefined {
  const anyFile = file as File & { path?: string; _path?: string };
  for (const key of ["path", "_path"] as const) {
    const path = anyFile[key];
    if (typeof path !== "string" || !path.trim()) continue;
    const trimmed = path.trim();
    // Some hosts hand a file:// URL on `.path`.
    if (/^file:/i.test(trimmed)) return pathFromFileUrl(trimmed) || undefined;
    if (trimmed.startsWith("/") || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
  }
  return undefined;
}

/** Decode `file:///…` / `file://localhost/…` clipboard URIs into absolute paths. */
export function pathFromFileUrl(raw: string): string | null {
  const s = raw.trim().replace(/^<|>$/g, "");
  if (!/^file:/i.test(s)) return null;
  try {
    const u = new URL(s);
    let path = decodeURIComponent(u.pathname || "");
    // Windows file:///C:/Users/... → pathname "/C:/Users/..." — drop the leading slash.
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    return path || null;
  } catch {
    return null;
  }
}

/** Finder/Explorer "Copy" often puts only `text/uri-list` (or plain file:// lines) on the clipboard. */
export function filePathsFromClipboard(data: DataTransfer | null | undefined): string[] {
  if (!data) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (p: string | null | undefined) => {
    const path = (p || "").trim();
    if (!path || seen.has(path)) return;
    seen.add(path);
    out.push(path);
  };
  for (const type of ["text/uri-list", "text/plain"]) {
    let raw = "";
    try {
      raw = data.getData(type) || "";
    } catch {
      raw = "";
    }
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      push(pathFromFileUrl(trimmed));
    }
  }
  return out;
}

export function readFile(file: File): Promise<Attachment | null> {
  // Prefer extension for SVG/etc. when the host leaves MIME empty or as text/xml.
  const isImage = isImageFile(file);
  const isPdf = isPdfFile(file);
  const isText = !isPdf && !isImage && (file.type.startsWith("text/") || TEXT_RE.test(file.name));
  if ((!isImage && !isPdf && !isText) || file.size > MAX_BYTES) return Promise.resolve(null);
  const imageMime = isImage
    ? file.type?.startsWith("image/")
      ? file.type
      : imageMimeFromPath(file.name)
    : "";
  // FileReader stamps data: from file.type — empty/wrong MIME (common for .svg) breaks <img>.
  const binary =
    isImage && imageMime && file.type !== imageMime
      ? new File([file], file.name || "image", { type: imageMime })
      : file;
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () =>
      resolve(
        isImage
          ? {
              kind: "image",
              name: file.name || "image",
              mime: imageMime || "image/png",
              data_url: String(reader.result),
            }
          : isPdf
            ? { kind: "pdf", name: file.name || "file.pdf", mime: "application/pdf", data_url: String(reader.result) }
            : { kind: "text", name: file.name || "file.txt", mime: file.type, text: String(reader.result) },
      );
    if (isImage || isPdf) reader.readAsDataURL(isImage ? binary : file);
    else reader.readAsText(file);
  });
}

/**
 * Prefer inlined image/pdf/text; otherwise a path-only `file` chip when the host gives a path
 * (paste/drop of xlsx etc., or Finder copy that only yields file:// URIs).
 */
export async function attachmentFromFile(file: File): Promise<Attachment | null> {
  const inlined = await readFile(file);
  if (inlined) {
    const path = fileAbsPath(file);
    return path ? { ...inlined, path } : inlined;
  }
  const path = fileAbsPath(file);
  if (!path) return null;
  return { kind: "file", name: file.name || path.split(/[/\\]/).pop() || "file", path };
}

/**
 * Decide paste/drop handling:
 * - Images (path or not) → media, inlined as data_url so the model can see them even
 *   outside the workspace (paste = access).
 * - Other on-disk files → `@` path chips.
 * - Path-less non-images → media when uri-list didn't already cover the paste.
 * Never attach the same path both ways.
 */
export function splitPasteFiles(
  files: File[],
  uriPaths: string[] = [],
): { pathMentions: string[]; media: File[]; imagePaths: string[] } {
  const pathMentions: string[] = [];
  const media: File[] = [];
  const imagePaths: string[] = [];
  const seen = new Set<string>();
  const pushPath = (p: string) => {
    const path = p.trim();
    if (!path || seen.has(path)) return;
    seen.add(path);
    pathMentions.push(path);
  };
  const pushImagePath = (p: string) => {
    const path = p.trim();
    if (!path || seen.has(path)) return;
    seen.add(path);
    imagePaths.push(path);
  };
  for (const f of files) {
    if (isImageFile(f)) {
      media.push(f);
      const path = fileAbsPath(f);
      if (path) seen.add(path);
      continue;
    }
    const path = fileAbsPath(f);
    if (path) {
      pushPath(path);
      continue;
    }
    // Blob without `.path`: uri-list (if any) already owns this paste.
    if (uriPaths.length) continue;
    media.push(f);
  }
  for (const p of uriPaths) {
    if (seen.has(p.trim())) continue;
    if (isImagePath(p)) pushImagePath(p);
    else pushPath(p);
  }
  return { pathMentions, media, imagePaths };
}

/** Guess a MIME type from an image path when the host blob has none. */
function imageMimeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".heic") || lower.endsWith(".heif")) return "image/heic";
  return "image/png";
}

/**
 * Load an on-disk image path into an inlined attachment (paste/Finder uri-list with no File).
 * Uses Tauri's convertFileSrc when available; falls back to file:// fetch.
 */
export async function attachmentFromImagePath(path: string): Promise<Attachment | null> {
  const trimmed = (path || "").trim();
  if (!trimmed || !isImagePath(trimmed)) return null;
  const name = trimmed.split(/[/\\]/).pop() || "image";
  const convert = (globalThis as { __TAURI__?: { core?: { convertFileSrc?: (p: string) => string } } })
    .__TAURI__?.core?.convertFileSrc;
  const url =
    typeof convert === "function"
      ? convert(trimmed)
      : trimmed.startsWith("/")
        ? `file://${encodeURI(trimmed)}`
        : `file:///${encodeURI(trimmed.replace(/\\/g, "/"))}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.size || blob.size > MAX_BYTES) return null;
    const mime = blob.type?.startsWith("image/") ? blob.type : imageMimeFromPath(trimmed);
    const file = Object.assign(new File([blob], name, { type: mime }), { path: trimmed });
    return attachmentFromFile(file);
  } catch {
    return null;
  }
}
