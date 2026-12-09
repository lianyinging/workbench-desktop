// Persistent widths for the three-pane shell (nav | chat | rail).
// Applied as CSS vars on :root so App grid + rail chrome stay in sync.

export const NAV_W_KEY = "ocw:nav-w";
export const RAIL_W_KEY = "ocw:rail-w";
export const ARTIFACT_RAIL_W_KEY = "ocw:artifact-rail-w";

export const NAV_W_DEFAULT = 300;
export const RAIL_W_DEFAULT = 332;
export const ARTIFACT_RAIL_W_DEFAULT = 560;

export const NAV_W_MIN = 220;
export const NAV_W_MAX = 480;
export const RAIL_W_MIN = 280;
export const RAIL_W_MAX = 520;
export const ARTIFACT_RAIL_W_MIN = 360;

function readStored(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: number) {
  try {
    localStorage.setItem(key, String(Math.round(value)));
  } catch {
    /* ignore */
  }
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

export function artifactRailMax(): number {
  return Math.min(window.innerWidth * 0.72, 960);
}

export function applyPaneWidths(opts?: {
  nav?: number;
  rail?: number;
  artifactRail?: number;
}) {
  const root = document.documentElement;
  if (opts?.nav != null) {
    const nav = clamp(opts.nav, NAV_W_MIN, NAV_W_MAX);
    root.style.setProperty("--nav-w", `${Math.round(nav)}px`);
    writeStored(NAV_W_KEY, nav);
  }
  if (opts?.rail != null) {
    const rail = clamp(opts.rail, RAIL_W_MIN, RAIL_W_MAX);
    root.style.setProperty("--rail-w", `${Math.round(rail)}px`);
    writeStored(RAIL_W_KEY, rail);
  }
  if (opts?.artifactRail != null) {
    const aw = clamp(opts.artifactRail, ARTIFACT_RAIL_W_MIN, artifactRailMax());
    root.style.setProperty("--artifact-rail-w", `${Math.round(aw)}px`);
    writeStored(ARTIFACT_RAIL_W_KEY, aw);
  }
}

/** Load persisted widths into CSS vars (call once on app mount). */
export function hydratePaneWidths() {
  applyPaneWidths({
    nav: readStored(NAV_W_KEY, NAV_W_DEFAULT),
    rail: readStored(RAIL_W_KEY, RAIL_W_DEFAULT),
  });
  // Only override the CSS `min(62vw, 960px)` default when the user has resized before.
  try {
    const raw = localStorage.getItem(ARTIFACT_RAIL_W_KEY);
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) applyPaneWidths({ artifactRail: n });
    }
  } catch {
    /* ignore */
  }
}

export function readPaneWidth(which: "nav" | "rail" | "artifactRail"): number {
  if (which === "nav") return readStored(NAV_W_KEY, NAV_W_DEFAULT);
  if (which === "rail") return readStored(RAIL_W_KEY, RAIL_W_DEFAULT);
  return readStored(ARTIFACT_RAIL_W_KEY, ARTIFACT_RAIL_W_DEFAULT);
}
