/** Colored file-type glyphs (copied from flowgame editor assets). */
const ICON_URLS = import.meta.glob("./assets/file-icons/*.png", {
  eager: true,
  import: "default",
}) as Record<string, string>;

const BY_BASENAME = new Map<string, string>();
for (const [path, url] of Object.entries(ICON_URLS)) {
  const base = path.split("/").pop()?.replace(/\.png$/i, "")?.toUpperCase();
  if (base) BY_BASENAME.set(base, url);
}

const ALIAS: Record<string, string> = {
  HTM: "HTML",
  JPEG: "JPG",
  YML: "YAML",
  XLS: "XLSX",
  DOC: "DOCX",
  PPT: "PPTX",
  MARKDOWN: "MD",
  TS: "JS",
  TSX: "JS",
  JSX: "JS",
  PY: "TXT",
  GO: "TXT",
  RS: "TXT",
  JAVA: "TXT",
  C: "TXT",
  CPP: "TXT",
  H: "TXT",
  SH: "TXT",
  TOML: "YAML",
  LOG: "TXT",
};

/** Resolve a colored type icon URL for a filename; undefined → caller uses fallback. */
export function fileTypeIconUrl(name: string): string | undefined {
  const ext = (name.split(".").pop() || "").toUpperCase();
  if (!ext) return undefined;
  const key = ALIAS[ext] || ext;
  return BY_BASENAME.get(key);
}
