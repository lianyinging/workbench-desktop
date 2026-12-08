// Thin bridge to the Tauri desktop shell. In the browser these are inert (isTauri() === false),
// so the SPA stays a single codebase. We use the injected `window.__TAURI__` global (the shell
// sets `withGlobalTauri`) instead of the @tauri-apps npm packages, so the browser build needs
// no Tauri dependencies.

export const isTauri = (): boolean =>
  typeof (globalThis as any).__TAURI__ !== "undefined";

/** App version for chrome labels. Prefers Tauri's getVersion; falls back to the shipped DMG version. */
export const FALLBACK_APP_VERSION = "0.3.5";

export async function getAppVersion(): Promise<string> {
  const api = (globalThis as any).__TAURI__?.app;
  if (api?.getVersion) {
    try {
      const v = await api.getVersion();
      if (typeof v === "string" && v.trim()) return v.trim();
    } catch {
      /* fall through */
    }
  }
  return FALLBACK_APP_VERSION;
}

// "macos" | "windows" | "linux" — injected by the shell (std::env::consts::OS) before the
// SPA loads; userAgent fallback covers browser dev. The macOS overlay-titlebar layout (and
// its traffic-light compensations) must NEVER apply on Windows, which keeps its native
// title bar (alignment bug, caught on Windows 2026-07-21).
export const platformOS = (): string => {
  const injected = (globalThis as any).__OCW_PLATFORM__;
  if (typeof injected === "string" && injected) return injected;
  return /mac/i.test(navigator.userAgent) ? "macos" : /win/i.test(navigator.userAgent) ? "windows" : "linux";
};

// macOS major version (26 for Tahoe), injected by the shell; 0 when unknown (browser dev).
// macOS 26 places the traffic lights itself, higher than the position the shell asks for,
// so the top strip lays out differently there (styles.css, `.macos-26`).
export const macosMajor = (): number => {
  const injected = (globalThis as any).__OCW_OS_VERSION__;
  const major = typeof injected === "string" ? parseInt(injected.split(".")[0], 10) : NaN;
  return Number.isFinite(major) ? major : 0;
};

export type DictationStatus = {
  recording: boolean;
  model_installed: boolean;
  model_verified: boolean;
  test_passed: boolean;
  download_in_progress: boolean;
  model_name: string;
  model_bytes: number;
  supported: boolean;
  device_summary: string;
  compatibility_reason: string | null;
};

export type DictationDownloadProgress = {
  downloaded_bytes: number;
  total_bytes: number;
};

const invoke = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> => {
  const tauri = (globalThis as any).__TAURI__;
  if (!tauri?.core?.invoke) return null;
  try {
    return (await tauri.core.invoke(cmd, args)) as T;
  } catch {
    return null;
  }
};

const invokeStrict = async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
  const tauri = (globalThis as any).__TAURI__;
  if (!tauri?.core?.invoke) throw new Error("This feature is available in the desktop app.");
  return (await tauri.core.invoke(cmd, args)) as T;
};

/** Open the native macOS folder picker (Tauri only). Returns the chosen path, or null. */
export async function pickFolder(): Promise<string | null> {
  const path = await invoke<string>("pick_folder");
  return typeof path === "string" && path ? path : null;
}

/**
 * Native Save As (Tauri). Prefer copying an on-disk `sourcePath`; otherwise write `data` bytes.
 * Returns the chosen path, null if cancelled / unavailable.
 */
export async function saveFileAs(opts: {
  defaultName: string;
  sourcePath?: string;
  data?: Uint8Array;
}): Promise<string | null> {
  const data = opts.data ? Array.from(opts.data) : null;
  const path = await invoke<string | null>("save_file_as", {
    defaultName: opts.defaultName,
    sourcePath: opts.sourcePath || null,
    data,
  });
  return typeof path === "string" && path ? path : null;
}

/** The folder picker that works EVERYWHERE: Tauri's native dialog in the desktop shell, else the
 * sidecar-opened OS dialog (the sidecar is local, so the browser GUI still gets a real picker —
 * owner report 2026-07-04: "Browse" was desktop-only and the browser had paste-a-path only). */
export async function chooseFolder(): Promise<string | null> {
  if (isTauri()) return pickFolder();
  const { pickFolderViaServer } = await import("./api");
  return pickFolderViaServer();
}

/** Open-at-login (macOS LaunchAgent). */
export const getAutostart = () => invoke<boolean>("get_autostart");
export const setAutostart = (enabled: boolean) => invoke<boolean>("set_autostart", { enabled });

/** Keep this system awake so scheduled tasks fire while idle (caffeinate on macOS,
 * SetThreadExecutionState on Windows). Persists across restarts. */
export const getKeepAwake = () => invoke<boolean>("get_keep_awake");
export const setKeepAwake = (enabled: boolean) => invoke<boolean>("set_keep_awake", { enabled });

/** Begin native window dragging from a custom title/header region. */
export const startWindowDrag = () => invoke<boolean>("start_window_drag");

// Local dictation is native-only. The browser build deliberately keeps this unavailable rather
// than silently sending microphone audio to a server.
export const getDictationStatus = () => invoke<DictationStatus>("get_dictation_status");
/** Instantaneous mic loudness 0..1 while recording (0 otherwise) — drives the composer's
 * live waveform. Cheap; poll at ~10Hz. */
export const getDictationLevel = () => invoke<number>("dictation_level");
export const startDictation = () => invokeStrict<DictationStatus>("start_dictation");
export const stopDictation = () => invokeStrict<string>("stop_dictation");
export const cancelDictation = () => invokeStrict<void>("cancel_dictation");
export const downloadDictationModel = () => invokeStrict<DictationStatus>("download_dictation_model");
export const cancelDictationModelDownload = () => invokeStrict<void>("cancel_dictation_model_download");
export const verifyDictationModel = () => invokeStrict<DictationStatus>("verify_dictation_model");
export const markDictationTestPassed = () => invokeStrict<DictationStatus>("mark_dictation_test_passed");
export const deleteDictationModel = () => invokeStrict<DictationStatus>("delete_dictation_model");

export async function listenDictationDownloadProgress(
  handler: (progress: DictationDownloadProgress) => void,
): Promise<() => void> {
  const listen = (globalThis as any).__TAURI__?.event?.listen;
  if (!listen) return () => {};
  return (await listen("dictation-download-progress", (event: { payload: DictationDownloadProgress }) => {
    handler(event.payload);
  })) as () => void;
}

// --- Auto-update (desktop only; browser builds see null / throw) -----------------

export type UpdateInfo = { version: string; notes: string };

/** Ask the shell whether a newer release exists (verified manifest; see lib.rs).
 * null = up to date, unreachable endpoint, or not the desktop app. */
export const checkForUpdate = () => invoke<UpdateInfo | null>("check_for_update");

/** Pre-fetch + verify the update bytes in the background so the install is instant.
 * The shell caches them keyed by version; calling again for the same version is a no-op.
 * Rejects when there is no update or the download fails — callers fall back to the
 * download-on-install path. */
export const downloadUpdate = () => invokeStrict<void>("download_update");

/** Drop the pre-fetched update bundle (freed on "Later" so a dismissed release
 * doesn't pin tens of MB for a weeks-long app run). */
export const clearPendingUpdate = () => invokeStrict<void>("clear_pending_update");

/** Install the update (pre-fetched bytes when available, else download + verify now),
 * then relaunch. Resolves only on failure paths (success restarts the process on macOS;
 * Windows hands off to the installer). */
export const installUpdate = () => invokeStrict<void>("install_update");

/** Open a URL in the user's browser: the Tauri opener plugin in the desktop app (wired in
 * src-tauri, `opener:default`), `window.open` in a browser. */
export function openExternal(url: string): void {
  const opener = (globalThis as any).__TAURI__?.opener;
  if (opener?.openUrl) {
    opener.openUrl(url).catch(() => window.open(url, "_blank", "noopener,noreferrer"));
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

// --- System notifications (macOS Notification Center / Windows Action Center) ---
// Wired via tauri-plugin-notification (`notification:default`). Browser falls back to
// the Web Notification API when available.

export type SystemNotificationOptions = {
  title: string;
  body?: string;
};

const notificationApi = () => (globalThis as any).__TAURI__?.notification;

/** Whether OS notification permission is already granted. */
export async function isNotificationPermissionGranted(): Promise<boolean> {
  const api = notificationApi();
  if (api?.isPermissionGranted) {
    try {
      return !!(await api.isPermissionGranted());
    } catch {
      /* fall through */
    }
  }
  if (isTauri()) {
    const tauri = (globalThis as any).__TAURI__;
    try {
      return !!(await tauri.core.invoke("plugin:notification|is_permission_granted"));
    } catch {
      /* fall through */
    }
  }
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

/** Ask the OS for notification permission. Returns true when granted. */
export async function requestNotificationPermission(): Promise<boolean> {
  const api = notificationApi();
  if (api?.requestPermission) {
    try {
      const result = await api.requestPermission();
      return result === "granted" || result === true;
    } catch {
      /* fall through */
    }
  }
  if (isTauri()) {
    const tauri = (globalThis as any).__TAURI__;
    try {
      const result = await tauri.core.invoke("plugin:notification|request_permission");
      return result === "granted";
    } catch {
      /* fall through */
    }
  }
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    try {
      return (await Notification.requestPermission()) === "granted";
    } catch {
      return false;
    }
  }
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

/**
 * Show a system notification (macOS / Windows). Requests permission when needed.
 * Soft-fails when not in the desktop app or when permission is denied.
 */
export async function showSystemNotification(opts: SystemNotificationOptions): Promise<boolean> {
  const title = (opts.title || "").trim();
  if (!title) return false;
  const body = opts.body?.trim() || undefined;
  const payload = body ? { title, body } : { title };

  let granted = await isNotificationPermissionGranted();
  if (!granted) granted = await requestNotificationPermission();
  if (!granted) return false;

  const api = notificationApi();
  if (api?.sendNotification) {
    try {
      await api.sendNotification(payload);
      return true;
    } catch {
      /* fall through */
    }
  }

  if (isTauri()) {
    const tauri = (globalThis as any).__TAURI__;
    try {
      await tauri.core.invoke("plugin:notification|notify", payload);
      return true;
    } catch {
      /* fall through */
    }
  }

  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      new Notification(title, body ? { body } : undefined);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Subscribe to macOS native fullscreen. In fullscreen the overlay traffic lights leave the
 * content edge, so the SPA drops the 84px brand inset (see `.is-fullscreen` in styles.css).
 * No-op in the browser. Returns an unsubscribe.
 */
export function subscribeFullscreen(onChange: (fullscreen: boolean) => void): () => void {
  const api = (globalThis as any).__TAURI__?.window;
  if (!api?.getCurrentWindow) {
    onChange(false);
    return () => {};
  }
  const win = api.getCurrentWindow();
  let alive = true;
  let unlisten: (() => void) | undefined;

  const sync = () => {
    Promise.resolve(win.isFullscreen())
      .then((v: boolean) => {
        if (alive) onChange(!!v);
      })
      .catch(() => {
        if (alive) onChange(false);
      });
  };

  sync();
  Promise.resolve(win.onResized?.(sync))
    .then((fn: unknown) => {
      if (typeof fn === "function") unlisten = fn as () => void;
    })
    .catch(() => {});

  // Fallback: some shells emit the fullscreen change as a scale/theme-less resize only;
  // also poll lightly while focused in case onResized is missing.
  const poll = window.setInterval(sync, 1000);

  return () => {
    alive = false;
    window.clearInterval(poll);
    unlisten?.();
  };
}
