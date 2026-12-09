import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { App as LeaferApp, Image as LeaferImage, Rect as LeaferRect } from "leafer-ui";
import { Icon, type IconName } from "./Icon";

export type ImageZoom = "fit" | 0.25 | 0.5 | 1 | 1.5 | 2 | 3;
/** Browse = pan preview; edit = Leafer Editor; paint = inpaint mask brush. */
export type CanvasMode = "browse" | "edit" | "paint";
type PaintTool = "brush" | "erase";

const ZOOM_OPTIONS: ImageZoom[] = ["fit", 0.25, 0.5, 1, 1.5, 2, 3];
const CANVAS_MODES: { id: CanvasMode; icon: IconName; tipKey: string; labelKey: string }[] = [
  { id: "browse", icon: "eye", tipKey: "rail.mode_browse_tip", labelKey: "rail.mode_browse" },
  { id: "edit", icon: "sliders", tipKey: "rail.mode_edit_tip", labelKey: "rail.mode_edit" },
  { id: "paint", icon: "pencil", tipKey: "rail.mode_paint_tip", labelKey: "rail.mode_paint" },
];
const BRUSH_SIZES = [12, 28, 48] as const;
const BOARD_PAD = 28;
const FIT_PADDING = 36;
const MASK_STROKE = "rgba(255, 59, 48, 0.55)";

/**
 * Simple rotate/resize cursors (no SVG filters).
 * Leafer defaults use feGaussianBlur filters that Chromium/Electron often reject,
 * which drops the custom cursor and can fall through to auto/text during drag.
 * @see https://www.leaferjs.com/ui/en/plugin/in/editor/config/cursor.html
 */
/**
 * Rotate cursor — Remix Icon `reset-right-line`.
 * @see https://remixicon.com/icon/reset-right-line
 * Cursor SVGs cannot use currentColor; bake fill + white halo for contrast.
 */
const EDITOR_ROTATE_SVG =
  `<svg width="24" height="24" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">` +
  `<g transform="rotate({{rotation}},12,12)">` +
  `<path fill="#fff" transform="translate(0.6 0.6)" d="M2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2V4C16.4183 4 20 7.58172 20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12C4 9.25022 5.38734 6.82447 7.50024 5.38451L7.5 8H9.5V2L3.5 2V4L5.99918 3.99989C3.57075 5.82434 2 8.72873 2 12Z"/>` +
  `<path fill="#111" d="M2 12C2 17.5228 6.47715 22 12 22C17.5228 22 22 17.5228 22 12C22 6.47715 17.5228 2 12 2V4C16.4183 4 20 7.58172 20 12C20 16.4183 16.4183 20 12 20C7.58172 20 4 16.4183 4 12C4 9.25022 5.38734 6.82447 7.50024 5.38451L7.5 8H9.5V2L3.5 2V4L5.99918 3.99989C3.57075 5.82434 2 8.72873 2 12Z"/>` +
  `</g></svg>`;

const EDITOR_RESIZE_SVG =
  `<svg width="24" height="24" xmlns="http://www.w3.org/2000/svg">` +
  `<g transform="rotate({{rotation}},12,12)">` +
  `<path fill-rule="evenodd" fill="#111" d="M3 11.4L7.5 8.0V10.4H16.5V8.0L21 11.4L16.5 14.9V12.4H7.5V14.9L3 11.4Z"/>` +
  `<path fill="none" stroke="#fff" stroke-width="1.2" d="M3 11.4L7.5 8.0V10.4H16.5V8.0L21 11.4L16.5 14.9V12.4H7.5V14.9L3 11.4Z"/>` +
  `</g></svg>`;

/**
 * Leafer Interaction paints `url(${item.url})` — the data URI must be quoted
 * (same as editor's internal toDataURL), otherwise CSS truncates at the comma
 * and the custom cursor never loads.
 * @see node_modules/@leafer-in/editor/src/editor/cursor.ts toDataURL
 */
function leaferCursorDataUrl(svg: string, rotation = 0): string {
  return (
    '"data:image/svg+xml,' +
    encodeURIComponent(svg.replace("{{rotation}}", String(rotation))) +
    '"'
  );
}

/** Static hot-spot cursor for the independent rotate knob (circle skips dynamic rotateCursor). */
const EDITOR_ROTATE_CURSOR_STATIC = {
  url: leaferCursorDataUrl(EDITOR_ROTATE_SVG, 0),
  x: 12,
  y: 12,
};

const EDITOR_ROTATE_CURSOR = { url: EDITOR_ROTATE_SVG, x: 12, y: 12 };
const EDITOR_RESIZE_CURSOR = { url: EDITOR_RESIZE_SVG, x: 12, y: 12 };

/** Checkerboard plate so transparent PNG/SVG alpha is visible. */
const CHECKER_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">` +
      `<rect width="16" height="16" fill="#ffffff"/>` +
      `<rect width="8" height="8" fill="#e6e9ef"/>` +
      `<rect x="8" y="8" width="8" height="8" fill="#e6e9ef"/>` +
      `</svg>`,
  );

const CHECKER_FILL = {
  type: "image" as const,
  url: CHECKER_URL,
  mode: "repeat" as const,
};

function localFileSrc(absPath?: string | null): string {
  const trimmed = (absPath || "").trim();
  if (!trimmed) return "";
  const convert = (globalThis as { __TAURI__?: { core?: { convertFileSrc?: (p: string) => string } } })
    .__TAURI__?.core?.convertFileSrc;
  if (typeof convert === "function") return convert(trimmed);
  if (trimmed.startsWith("/")) return `file://${encodeURI(trimmed)}`;
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return `file:///${encodeURI(trimmed.replace(/\\/g, "/"))}`;
  return "";
}

function readScale(app: LeaferApp | null): number {
  const raw = app?.tree?.zoomLayer?.scale;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (raw && typeof raw === "object" && "x" in raw) {
    const x = Number((raw as { x?: number }).x);
    if (Number.isFinite(x) && x > 0) return x;
  }
  return 1;
}

/** True when the Leafer host has a real layout box (fit against 0×0 parks the image off-screen). */
function viewportReady(app: LeaferApp | null, host?: HTMLElement | null): boolean {
  const hostW = host?.clientWidth ?? 0;
  const hostH = host?.clientHeight ?? 0;
  if (hostW >= 8 && hostH >= 8) return true;
  const b = (app as { canvas?: { bounds?: { width?: number; height?: number } } } | null)?.canvas
    ?.bounds;
  return !!b && (b.width ?? 0) >= 8 && (b.height ?? 0) >= 8;
}

/**
 * Fit the board into the viewport (centered), but never enlarge past 100%.
 * Leafer `zoom("fit")` will upscale small images to fill the pane (up to zoom.max=16 → 1600%).
 * Preview default should shrink large images only.
 * Returns false when the viewport is not ready yet — caller should retry on resize.
 */
function zoomFitNoUpscale(
  app: LeaferApp | null,
  padding = FIT_PADDING,
  host?: HTMLElement | null,
): boolean {
  if (!app?.tree?.zoom) return false;
  if (!viewportReady(app, host)) return false;
  app.tree.zoom("fit", padding);
  // Cap at 100%: zoom(1) scales around the viewport center, so fit's centering is kept.
  if (readScale(app) > 1) app.tree.zoom(1);
  return true;
}

type CursorName =
  | "grab"
  | "grabbing"
  | "crosshair"
  | "move"
  | "default"
  | "pointer";

type CursorTarget = { cursor?: CursorName | string; updateCursor?: () => void };

type LeaferEditor = {
  cancel?: () => void;
  visible?: boolean;
  hittable?: boolean;
  target?: unknown;
  config?: Record<string, unknown> & { lockRatio?: boolean | "corner" };
  editBox?: { circle?: { cursor?: unknown; name?: string } };
  flip?: (axis: "x" | "y") => void;
  rotateOf?: (origin: string | { x: number; y: number }, rotation: number) => void;
  updateEditTool?: () => void;
};

/**
 * EditBox defaults circle.cursor to 'crosshair', and updatePointCursor() returns
 * early for name==='circle' without applying rotateCursor. Force the rotate icon.
 */
function ensureRotateKnobCursor(app: LeaferApp | null) {
  const circle = getEditor(app)?.editBox?.circle;
  if (!circle) return;
  circle.cursor = EDITOR_ROTATE_CURSOR_STATIC;
}

type MaskPen = {
  setStyle: (style: Record<string, unknown>) => MaskPen | void;
  moveTo: (x: number, y: number) => MaskPen | void;
  lineTo: (x: number, y: number) => MaskPen | void;
  clear: () => void;
  x?: number;
  y?: number;
};

type MaskBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  hittable?: boolean;
  visible?: boolean;
  children?: unknown[];
  add: (child: unknown) => void;
  remove?: (child: unknown) => void;
  clear?: () => void;
  getInnerPoint?: (world: { x: number; y: number }) => { x: number; y: number };
};

type MediaGroup = {
  editable?: boolean;
  hittable?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  scaleX?: number;
  scaleY?: number;
  scale?: number;
  rotation?: number;
  skewX?: number;
  skewY?: number;
  add: (child: unknown) => void;
};

function getEditor(app: LeaferApp | null): LeaferEditor | null {
  return (app as { editor?: LeaferEditor } | null)?.editor ?? null;
}

function ensureEditTarget(scene: SceneRefs | null) {
  const editor = getEditor(scene?.app ?? null);
  if (!editor || !scene?.media) return null;
  if (!editor.target) editor.target = scene.media;
  return editor;
}

/**
 * Clear transform + leftover width/height from editSize:'size' drags.
 * Size-mode resize on a Group grows the frame without stretching children,
 * which leaves empty checkerboard inside the selection box.
 */
function resetMediaTransform(media: MediaGroup | null | undefined) {
  if (!media) return;
  media.x = 0;
  media.y = 0;
  media.rotation = 0;
  media.skewX = 0;
  media.skewY = 0;
  if ("scale" in media) media.scale = 1;
  media.scaleX = 1;
  media.scaleY = 1;
  // Drop explicit size so bounds hug children again (image + board pad).
  (media as { width?: number | undefined }).width = undefined;
  (media as { height?: number | undefined }).height = undefined;
}

/** Idle cursor per mode — Leafer UI `cursor` API. @see https://www.leaferjs.com/ui/reference/UI/cursor.html */
function modeIdleCursor(mode: CanvasMode): CursorName {
  if (mode === "paint") return "crosshair";
  if (mode === "edit") return "default";
  return "grab";
}

function applyCursor(el: CursorTarget | null | undefined, cursor: CursorName) {
  if (!el) return;
  el.cursor = cursor;
  try {
    el.updateCursor?.();
  } catch {
    /* optional */
  }
}

/**
 * Set cursors only on content leaves — never stamp app/tree.
 * Stamping the root forces a single CSS cursor on the view and fights Editor
 * control-point cursors (rotate/resize), which is one path to the I-beam flash.
 */
function setSceneCursors(scene: SceneRefs | null, cursor: CursorName, imageCursor?: CursorName) {
  if (!scene) return;
  applyCursor(scene.board as CursorTarget, cursor);
  applyCursor(scene.image as CursorTarget, imageCursor ?? cursor);
  applyCursor(scene.media as unknown as CursorTarget, imageCursor ?? cursor);
  applyCursor(scene.maskBox as unknown as CursorTarget, cursor);
}

function setEditorActive(app: LeaferApp | null, on: boolean, target?: unknown) {
  const editor = (app as { editor?: LeaferEditor } | null)?.editor;
  if (!editor) return;
  editor.visible = on;
  editor.hittable = on;
  if (!on) {
    try {
      editor.cancel?.();
    } catch {
      /* ignore */
    }
    editor.target = undefined;
    return;
  }
  if (target !== undefined) editor.target = target;
}

/**
 * Toggle left-drag pan vs leave left-click for Editor / brush.
 * Space + middle-mouse pan stay on in every mode.
 * @see https://www.leaferjs.com/ui/guide/advanced/viewport.html
 * @see https://www.leaferjs.com/ui/guide/plugin/editor.html
 */
function applyModeConfig(app: LeaferApp | null, mode: CanvasMode, scene?: SceneRefs | null) {
  if (!app?.config) return;
  const move = (app.config.move ??= {}) as {
    drag?: boolean;
    holdSpaceKey?: boolean;
    holdMiddleKey?: boolean;
    dragEmpty?: boolean;
  };
  const browse = mode === "browse";
  const edit = mode === "edit";
  move.drag = browse;
  move.dragEmpty = browse;
  move.holdSpaceKey = true;
  move.holdMiddleKey = true;

  if (scene?.media) {
    scene.media.editable = edit;
    scene.media.hittable = true;
  }
  if (scene?.image) {
    (scene.image as { editable?: boolean }).editable = false;
    (scene.image as { hittable?: boolean }).hittable = true;
  }
  if (scene?.board) {
    (scene.board as { editable?: boolean }).editable = false;
  }
  if (scene?.maskBox) {
    // Mask layer only intercepts hits while painting.
    scene.maskBox.hittable = mode === "paint";
    scene.maskBox.visible = true;
  }

  if (edit && scene?.media) {
    // Entering edit: drop any stale size-mode frame so the box matches the image.
    const w = (scene.media as { width?: number }).width;
    const h = (scene.media as { height?: number }).height;
    if ((typeof w === "number" && w > 0) || (typeof h === "number" && h > 0)) {
      (scene.media as { width?: number | undefined }).width = undefined;
      (scene.media as { height?: number | undefined }).height = undefined;
    }
  }

  setEditorActive(app, edit, edit ? scene?.media : undefined);
  if (edit) {
    try {
      getEditor(app)?.updateEditTool?.();
    } catch {
      /* optional */
    }
    ensureRotateKnobCursor(app);
  }

  const idle = modeIdleCursor(mode);
  setSceneCursors(scene ?? null, idle, edit ? "move" : idle);
}

type SceneRefs = {
  app: LeaferApp;
  board: LeaferRect;
  image: LeaferImage;
  media: MediaGroup;
  maskBox: MaskBox;
  maskPen: MaskPen;
  /** Reserved for future mask / inpaint overlay helpers. */
  overlay: { clear: () => void; add: (child: unknown) => void };
};

/**
 * Right-rail image preview on a Leafer infinite canvas (design viewport).
 * Modes: browse | edit (@leafer-in/editor) | paint (inpaint mask).
 * @see https://www.leaferjs.com/ui/guide/framework/react/
 */
export function ImageCanvasPreview({
  src,
  absPath,
}: {
  src?: string | null;
  absPath?: string | null;
}) {
  const { t } = useTranslation();
  const displaySrc = (src || "").trim() || localFileSrc(absPath);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneRefs | null>(null);
  const pendingSrcRef = useRef(displaySrc);
  pendingSrcRef.current = displaySrc;
  const fitModeRef = useRef(true);
  const modeRef = useRef<CanvasMode>("browse");
  const paintToolRef = useRef<PaintTool>("brush");
  const brushSizeRef = useRef<number>(BRUSH_SIZES[1]);
  const paintingRef = useRef(false);
  const spaceHeldRef = useRef(false);
  const [mode, setMode] = useState<CanvasMode>("browse");
  const [paintTool, setPaintTool] = useState<PaintTool>("brush");
  const [brushSize, setBrushSize] = useState<number>(BRUSH_SIZES[1]);
  const [lockRatio, setLockRatio] = useState(true);
  const [grid, setGrid] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [fitMode, setFitMode] = useState(true);
  const [panning, setPanning] = useState(false);
  const [scalePct, setScalePct] = useState(100);
  const [natSize, setNatSize] = useState<{ w: number; h: number } | null>(null);
  /** Portaled tip — CSS ::after tips clip under Leafer/overflow on the canvas. */
  const [floatTip, setFloatTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const tipBind = useCallback((text: string) => {
    const place = (el: EventTarget | null) => {
      const node = el as HTMLElement | null;
      if (!node?.getBoundingClientRect) return;
      const r = node.getBoundingClientRect();
      setFloatTip({ text, x: r.left + r.width / 2, y: r.top });
    };
    return {
      "data-tip": text,
      onMouseEnter: (e: React.MouseEvent<HTMLElement>) => place(e.currentTarget),
      onMouseLeave: () => setFloatTip(null),
      onFocus: (e: React.FocusEvent<HTMLElement>) => place(e.currentTarget),
      onBlur: () => setFloatTip(null),
    };
  }, []);

  const setCanvasMode = (next: CanvasMode) => {
    modeRef.current = next;
    setMode(next);
    setPanning(false);
    paintingRef.current = false;
    const scene = sceneRef.current;
    applyModeConfig(scene?.app ?? null, next, scene);
  };

  const setPaintToolMode = (tool: PaintTool) => {
    paintToolRef.current = tool;
    setPaintTool(tool);
  };

  const setBrush = (size: number) => {
    brushSizeRef.current = size;
    setBrushSize(size);
  };

  const clearMask = () => {
    try {
      sceneRef.current?.overlay.clear();
    } catch {
      /* ignore */
    }
  };

  const toggleLockRatio = () => {
    setLockRatio((prev) => {
      const next = !prev;
      const editor = ensureEditTarget(sceneRef.current);
      if (editor?.config) {
        editor.config.lockRatio = next;
        try {
          editor.updateEditTool?.();
        } catch {
          /* optional */
        }
      }
      return next;
    });
  };

  const rotateSelected = (deg: number) => {
    const editor = ensureEditTarget(sceneRef.current);
    try {
      editor?.rotateOf?.("center", deg);
    } catch {
      /* ignore */
    }
  };

  const flipSelected = (axis: "x" | "y") => {
    const editor = ensureEditTarget(sceneRef.current);
    try {
      editor?.flip?.(axis);
    } catch {
      /* ignore */
    }
  };

  const resetEditTransform = () => {
    const scene = sceneRef.current;
    if (!scene) return;
    resetMediaTransform(scene.media);
    const editor = ensureEditTarget(scene);
    try {
      editor?.updateEditTool?.();
    } catch {
      /* optional */
    }
    ensureRotateKnobCursor(scene.app);
  };

  const syncScaleLabel = (asFit?: boolean) => {
    const pct = Math.max(1, Math.round(readScale(sceneRef.current?.app ?? null) * 100));
    setScalePct(pct);
    if (asFit === true) {
      fitModeRef.current = true;
      setFitMode(true);
    } else if (asFit === false) {
      fitModeRef.current = false;
      setFitMode(false);
    } else if (fitModeRef.current) {
      fitModeRef.current = false;
      setFitMode(false);
    }
  };

  const zoomToFit = () => {
    const app = sceneRef.current?.app;
    if (!app?.tree?.zoom) return;
    if (zoomFitNoUpscale(app, FIT_PADDING, hostRef.current)) syncScaleLabel(true);
  };

  const zoomToActual = () => {
    const app = sceneRef.current?.app;
    if (!app?.tree?.zoom) return;
    app.tree.zoom(1);
    syncScaleLabel(false);
    setScalePct(100);
  };

  // Boot Leafer once for this host; StrictMode double-mount is handled by destroy().
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let offZoom: (() => void) | undefined;
    let offMove: (() => void) | undefined;
    let offPaint: (() => void) | undefined;
    let resizeObs: ResizeObserver | null = null;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceHeldRef.current = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") spaceHeldRef.current = false;
    };

    const onDblClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(".artifact-canvas-tools"))
        return;
      // Keep double-click fit for browse; edit uses Editor gestures.
      if (modeRef.current !== "browse") return;
      e.preventDefault();
      zoomToFit();
    };
    /** Snapshot of Leafer view cursor at pointer-down; restored if drag flashes I-beam. */
    let frozenViewCursor = "";
    let dragArmed = false;

    const leaferViewEl = (): HTMLElement | null => {
      const scene = sceneRef.current;
      const view = (scene?.app as { view?: HTMLElement | string } | null)?.view;
      if (view && typeof view !== "string") return view;
      return (
        (host.querySelector(".leafer-app-view") as HTMLElement | null) ||
        (host.querySelector("canvas") as HTMLElement | null)?.parentElement ||
        host
      );
    };

    const isBadDragCursor = (c: string) =>
      !c || c === "auto" || c === "text" || c === "vertical-text" || c === "undefined";

    const lockDragCursor = () => {
      if (!dragArmed) return;
      const el = leaferViewEl();
      if (!el) return;
      const cur = el.style.cursor || "";
      // Keep a good hover cursor as the freeze source.
      if (!isBadDragCursor(cur) && cur !== "undefined") frozenViewCursor = cur;
      // While dragging, empty/auto/text → I-beam on macOS/Electron; restore hover cursor.
      if (frozenViewCursor && isBadDragCursor(cur)) el.style.cursor = frozenViewCursor;
    };

    const endPanCursor = () => {
      dragArmed = false;
      frozenViewCursor = "";
      setPanning(false);
      paintingRef.current = false;
      const idle = modeIdleCursor(modeRef.current);
      setSceneCursors(sceneRef.current, idle, modeRef.current === "edit" ? "move" : idle);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 1) return;
      if (
        (e.target as HTMLElement | null)?.closest?.(
          ".artifact-canvas-tools",
        )
      )
        return;
      dragArmed = true;
      const el = leaferViewEl();
      frozenViewCursor = el?.style.cursor || "";
      // Capture after Leafer paints hover cursor on this down.
      requestAnimationFrame(() => {
        const now = leaferViewEl()?.style.cursor || "";
        if (!isBadDragCursor(now)) frozenViewCursor = now;
      });
      const browsing = modeRef.current === "browse";
      if (browsing || e.button === 1 || spaceHeldRef.current) {
        setPanning(true);
        setSceneCursors(sceneRef.current, "crosshair");
        frozenViewCursor = "crosshair";
      }
    };
    const onPointerMove = () => lockDragCursor();
    const onDragStart = (e: DragEvent) => {
      // Block HTML5 drag / text-selection ghost which surfaces the I-beam cursor.
      e.preventDefault();
    };
    const onSelectStart = (e: Event) => {
      if (!dragArmed && !host.contains(e.target as Node)) return;
      e.preventDefault();
    };
    host.addEventListener("dblclick", onDblClick);
    host.addEventListener("pointerdown", onPointerDown);
    host.addEventListener("pointermove", onPointerMove);
    host.addEventListener("dragstart", onDragStart);
    host.addEventListener("selectstart", onSelectStart);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("selectstart", onSelectStart, true);
    window.addEventListener("pointerup", endPanCursor);
    window.addEventListener("pointercancel", endPanCursor);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    void (async () => {
      const leafer = await import("leafer-ui");
      const { App, Rect, Image, Group, Box, Pen, Ellipse, ImageEvent, ZoomEvent, PointerEvent } = leafer as typeof leafer & {
        Box: new (data?: Record<string, unknown>) => MaskBox;
        Pen: new () => MaskPen;
        Ellipse: new (data?: Record<string, unknown>) => { destroy?: () => void };
        PointerEvent: { DOWN: string; MOVE: string; UP: string };
      };
      const MoveEvent = (leafer as { MoveEvent?: { MOVE: string } }).MoveEvent;
      await import("@leafer-in/viewport");
      await import("@leafer-in/view");
      await import("@leafer-in/resize");
      await import("@leafer-in/editor");
      if (cancelled || !hostRef.current) return;

      const app = new App({
        view: host,
        fill: "transparent",
        // editor:{} creates sky + app.editor; keep design viewport for wheel zoom / pan.
        // @see https://www.leaferjs.com/ui/guide/plugin/editor.html
        // Cursor config: https://www.leaferjs.com/ui/en/plugin/in/editor/config/cursor.html
        editor: {
          // scale（不是默认 size）：按比例缩放，避免 Group 被拉宽后子图留在左上、右侧空棋盘。
          // @see https://www.leaferjs.com/ui/guide/plugin/editor/config.html
          editSize: "scale",
          around: "center",
          lockRatio: true,
          // Rotate only via the bottom knob — hide corner rotate points so
          // resize handles never flash the rotate cursor.
          hideRotatePoints: true,
          // Hide bottom mid-edge handle; it sits under the rotate knob.
          middlePoint: [{}, {}, { visible: false }, {}],
          circleDirection: "bottom",
          circleMargin: 40,
          // Leafer skips dynamic rotateCursor for name==='circle' — set static here.
          // Rotate cursor therefore only appears while hovering this knob.
          circle: {
            width: 14,
            height: 14,
            hitRadius: 10,
            // Must be quoted data-URI — see leaferCursorDataUrl().
            cursor: EDITOR_ROTATE_CURSOR_STATIC,
          },
          moveCursor: "move",
          resizeCursor: EDITOR_RESIZE_CURSOR,
          rotateCursor: EDITOR_ROTATE_CURSOR,
          // Avoid accidental inner text-editor (I-beam) on image groups.
          preventEditInner: true,
          openInner: "none",
        },
        tree: { type: "design" },
        wheel: { zoomMode: true, preventDefault: true, zoomSpeed: 0.5 },
        // Without pointer.preventDefault, browser starts a text-selection drag → I-beam cursor.
        pointer: { preventDefault: true },
        touch: { preventDefault: true },
        move: {
          drag: true,
          holdSpaceKey: true,
          holdMiddleKey: true,
          dragEmpty: true,
        },
        zoom: { min: 0.05, max: 16 },
      });

      const board = new Rect({
        x: 0,
        y: 0,
        width: 240,
        height: 180,
        fill: CHECKER_FILL,
        cornerRadius: 4,
        editable: false,
        shadow: {
          x: 0,
          y: 8,
          blur: 28,
          color: "rgba(0,0,0,0.18)",
        },
      });
      const image = new Image({
        x: BOARD_PAD,
        y: BOARD_PAD,
        url: "",
        draggable: false,
        editable: false,
      });
      const maskPen = new Pen() as MaskPen;
      const maskBox = new Box({
        x: BOARD_PAD,
        y: BOARD_PAD,
        width: 1,
        height: 1,
        fill: "rgba(0,0,0,0)",
        overflow: "hide",
        hittable: false,
        editable: false,
      }) as MaskBox;
      maskBox.add(maskPen);

      const media = new Group({ editable: false }) as unknown as MediaGroup;
      media.add(board);
      media.add(image);
      media.add(maskBox);
      app.tree.add(media);

      const fitBoard = () => {
        const w = Math.max(1, Number(image.width) || 1);
        const h = Math.max(1, Number(image.height) || 1);
        board.width = w + BOARD_PAD * 2;
        board.height = h + BOARD_PAD * 2;
        image.x = BOARD_PAD;
        image.y = BOARD_PAD;
        maskBox.x = BOARD_PAD;
        maskBox.y = BOARD_PAD;
        maskBox.width = w;
        maskBox.height = h;
        setNatSize({ w: Math.round(w), h: Math.round(h) });
      };

      const refitCentered = () => {
        if (cancelled) return;
        if (zoomFitNoUpscale(app, FIT_PADDING, hostRef.current)) syncScaleLabel(true);
      };

      const onLoaded = () => {
        fitBoard();
        // Rail/layout often settles after LOADED — fit once, then again on the next
        // frames so the board is centered in the real viewport (not a 0×0 boot box).
        refitCentered();
        requestAnimationFrame(() => {
          refitCentered();
          requestAnimationFrame(refitCentered);
        });
      };
      image.on(ImageEvent.LOADED, onLoaded);

      const onHostResize = () => {
        if (cancelled || !fitModeRef.current) return;
        refitCentered();
      };
      resizeObs =
        typeof ResizeObserver !== "undefined" ? new ResizeObserver(onHostResize) : null;
      resizeObs?.observe(host);

      const onZoom = () => syncScaleLabel();
      const onMove = () => {
        if (fitModeRef.current) syncScaleLabel(false);
      };
      app.tree.on(ZoomEvent.ZOOM, onZoom);
      if (MoveEvent?.MOVE) app.tree.on(MoveEvent.MOVE, onMove);
      offZoom = () => {
        try {
          app.tree.off(ZoomEvent.ZOOM, onZoom);
        } catch {
          /* ignore */
        }
      };
      offMove = () => {
        if (!MoveEvent?.MOVE) return;
        try {
          app.tree.off(MoveEvent.MOVE, onMove);
        } catch {
          /* ignore */
        }
      };

      type PaintEvt = {
        buttons?: number;
        left?: boolean;
        middle?: boolean;
        getInnerPoint?: (relative?: unknown) => { x: number; y: number };
        x?: number;
        y?: number;
      };

      const pointInMask = (e: PaintEvt): { x: number; y: number } | null => {
        if (typeof e.getInnerPoint === "function") {
          try {
            return e.getInnerPoint(maskBox);
          } catch {
            /* fall through */
          }
        }
        if (typeof maskBox.getInnerPoint === "function" && e.x != null && e.y != null) {
          try {
            return maskBox.getInnerPoint({ x: e.x, y: e.y });
          } catch {
            return null;
          }
        }
        return null;
      };

      /**
       * Brush = red stroke on maskPen.
       * Erase = filled Ellipse stamps with eraser:true as siblings AFTER maskPen.
       * Leafer eraser only punches lower siblings and does not paint itself;
       * stroked Path+eraser was incorrectly drawing opaque lines (see screenshot).
       * @see https://www.leaferjs.com/ui/reference/UI/eraser.html
       */
      let lastErasePt: { x: number; y: number } | null = null;

      const stampEraser = (pt: { x: number; y: number }) => {
        const size = Math.max(4, brushSizeRef.current);
        const r = size / 2;
        // Filled disc — docs use fill (not stroke) for eraser shapes.
        maskBox.add(
          new Ellipse({
            x: pt.x - r,
            y: pt.y - r,
            width: size,
            height: size,
            fill: "#000",
            eraser: true,
            editable: false,
            hittable: false,
          }),
        );
        lastErasePt = pt;
      };

      const clearMaskLayer = () => {
        try {
          maskPen.clear();
        } catch {
          /* ignore */
        }
        // Remove eraser stamps (siblings of maskPen), keep the pen itself.
        const kids = [...(maskBox.children || [])];
        for (const child of kids) {
          if (child === maskPen) continue;
          try {
            maskBox.remove?.(child);
            (child as { destroy?: () => void }).destroy?.();
          } catch {
            /* ignore */
          }
        }
      };

      const beginStroke = (e: PaintEvt) => {
        const pt = pointInMask(e);
        if (!pt) return;
        const size = brushSizeRef.current;
        const erase = paintToolRef.current === "erase";
        if (erase) {
          stampEraser(pt);
        } else {
          lastErasePt = null;
          maskPen.setStyle({
            stroke: MASK_STROKE,
            strokeWidth: size,
            strokeCap: "round",
            strokeJoin: "round",
            editable: false,
            eraser: false,
          });
          maskPen.moveTo(pt.x, pt.y);
        }
        paintingRef.current = true;
      };

      const continueStroke = (e: PaintEvt) => {
        if (!paintingRef.current) return;
        const pt = pointInMask(e);
        if (!pt) return;
        if (paintToolRef.current === "erase") {
          // Stamp along the path so erase feels continuous (step ~1/3 brush).
          const prev = lastErasePt;
          const step = Math.max(2, brushSizeRef.current / 3);
          if (!prev) {
            stampEraser(pt);
            return;
          }
          const dx = pt.x - prev.x;
          const dy = pt.y - prev.y;
          const dist = Math.hypot(dx, dy);
          if (dist < step) return;
          const n = Math.floor(dist / step);
          for (let i = 1; i <= n; i++) {
            stampEraser({
              x: prev.x + (dx * i) / n,
              y: prev.y + (dy * i) / n,
            });
          }
          return;
        }
        maskPen.lineTo(pt.x, pt.y);
      };

      const onPaintDown = (e: PaintEvt) => {
        if (modeRef.current !== "paint") return;
        if (spaceHeldRef.current || e.middle) return;
        if (e.left === false) return;
        if (typeof e.buttons === "number" && (e.buttons & 1) === 0) return;
        beginStroke(e);
      };
      const onPaintMove = (e: PaintEvt) => continueStroke(e);
      const onPaintUp = () => {
        paintingRef.current = false;
        lastErasePt = null;
      };

      app.tree.on(PointerEvent.DOWN, onPaintDown);
      app.tree.on(PointerEvent.MOVE, onPaintMove);
      app.tree.on(PointerEvent.UP, onPaintUp);
      offPaint = () => {
        try {
          app.tree.off(PointerEvent.DOWN, onPaintDown);
          app.tree.off(PointerEvent.MOVE, onPaintMove);
          app.tree.off(PointerEvent.UP, onPaintUp);
        } catch {
          /* ignore */
        }
      };

      sceneRef.current = {
        app,
        board,
        image,
        media,
        maskBox,
        maskPen,
        overlay: {
          clear: () => clearMaskLayer(),
          add: (child: unknown) => maskBox.add(child),
        },
      };

      // Start with editor idle — browse is default.
      setEditorActive(app, false);
      applyModeConfig(app, modeRef.current, sceneRef.current);

      const next = pendingSrcRef.current;
      if (next) image.url = next;
      else refitCentered();
    })().catch(() => {
      /* jsdom / missing canvas — host still shows chrome */
    });

    return () => {
      cancelled = true;
      host.removeEventListener("dblclick", onDblClick);
      host.removeEventListener("pointerdown", onPointerDown);
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("dragstart", onDragStart);
      host.removeEventListener("selectstart", onSelectStart);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("selectstart", onSelectStart, true);
      window.removeEventListener("pointerup", endPanCursor);
      window.removeEventListener("pointercancel", endPanCursor);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      try {
        resizeObs?.disconnect();
      } catch {
        /* ignore */
      }
      offZoom?.();
      offMove?.();
      offPaint?.();
      const scene = sceneRef.current;
      sceneRef.current = null;
      try {
        setEditorActive(scene?.app ?? null, false);
        scene?.app.destroy();
      } catch {
        /* ignore */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot once
  }, []);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.image.url = displaySrc || "";
    if (!displaySrc) {
      scene.board.width = 240;
      scene.board.height = 180;
      scene.maskBox.width = 1;
      scene.maskBox.height = 1;
      try {
        scene.overlay.clear();
      } catch {
        /* ignore */
      }
      setNatSize(null);
      fitModeRef.current = true;
      setFitMode(true);
      setScalePct(100);
      return;
    }
    fitModeRef.current = true;
    setFitMode(true);
  }, [displaySrc]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const applyZoom = (opt: ImageZoom) => {
    const app = sceneRef.current?.app;
    if (!app?.tree?.zoom) return;
    if (opt === "fit") {
      if (zoomFitNoUpscale(app, FIT_PADDING, hostRef.current)) syncScaleLabel(true);
      return;
    }
    app.tree.zoom(opt);
    syncScaleLabel(false);
    setScalePct(Math.round(opt * 100));
  };

  const zoomLabel = fitMode
    ? `${t("rail.zoom_fit")} · ${t("rail.zoom_pct", { pct: scalePct })}`
    : t("rail.zoom_pct", { pct: scalePct });

  return (
    <div
      className={
        "artifact-canvas" +
        (grid ? " has-grid" : "") +
        (panning ? " is-panning" : "") +
        ` mode-${mode}`
      }
      data-testid="artifact-image-canvas"
      data-mode={mode}
    >
      <div ref={hostRef} className="artifact-leafer-host" data-testid="artifact-leafer-host" />
      {!displaySrc && (
        <div className="artifact-canvas-empty" aria-hidden>
          <Icon name="image" size={28} />
        </div>
      )}
      {natSize && (
        <div className="artifact-canvas-meta" data-testid="artifact-image-size">
          {t("rail.image_size", { w: natSize.w, h: natSize.h })}
        </div>
      )}
      {/* One bottom-right chrome: mode + context tools + zoom — avoids left-edge tip clipping. */}
      <div
        className="artifact-canvas-tools"
        data-testid="artifact-canvas-tools"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div
          className="artifact-mode-switch"
          data-testid="artifact-mode-switch"
          role="tablist"
          aria-label={t("rail.mode_switch")}
        >
          {CANVAS_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={mode === m.id}
              className={"artifact-tool-btn" + (mode === m.id ? " is-on" : "")}
              data-testid={`artifact-mode-${m.id}`}
              {...tipBind(t(m.tipKey))}
              aria-label={t(m.labelKey)}
              onClick={() => setCanvasMode(m.id)}
            >
              <Icon name={m.icon} size={15} />
            </button>
          ))}
        </div>
        {mode === "edit" && (
          <div
            className="artifact-sub-tools"
            data-testid="artifact-edit-tools"
            role="toolbar"
            aria-label={t("rail.edit_tools")}
          >
            <span className="artifact-sub-sep" aria-hidden />
            <button
              type="button"
              className={"artifact-tool-btn" + (lockRatio ? " is-on" : "")}
              data-testid="artifact-edit-lock-ratio"
              {...tipBind(t("rail.edit_lock_ratio"))}
              aria-label={t("rail.edit_lock_ratio")}
              aria-pressed={lockRatio}
              onClick={() => toggleLockRatio()}
            >
              <Icon name="pin" size={15} />
            </button>
            <button
              type="button"
              className="artifact-tool-btn"
              data-testid="artifact-edit-rotate-ccw"
              {...tipBind(t("rail.edit_rotate_ccw"))}
              aria-label={t("rail.edit_rotate_ccw")}
              onClick={() => rotateSelected(-90)}
            >
              <Icon name="undo" size={15} />
            </button>
            <button
              type="button"
              className="artifact-tool-btn"
              data-testid="artifact-edit-rotate-cw"
              {...tipBind(t("rail.edit_rotate_cw"))}
              aria-label={t("rail.edit_rotate_cw")}
              onClick={() => rotateSelected(90)}
            >
              <Icon name="refresh" size={15} />
            </button>
            <button
              type="button"
              className="artifact-tool-btn artifact-edit-flip"
              data-testid="artifact-edit-flip-h"
              {...tipBind(t("rail.edit_flip_h"))}
              aria-label={t("rail.edit_flip_h")}
              onClick={() => flipSelected("x")}
            >
              <span className="artifact-edit-flip-label">H</span>
            </button>
            <button
              type="button"
              className="artifact-tool-btn artifact-edit-flip"
              data-testid="artifact-edit-flip-v"
              {...tipBind(t("rail.edit_flip_v"))}
              aria-label={t("rail.edit_flip_v")}
              onClick={() => flipSelected("y")}
            >
              <span className="artifact-edit-flip-label">V</span>
            </button>
            <button
              type="button"
              className="artifact-tool-btn"
              data-testid="artifact-edit-reset"
              {...tipBind(t("rail.edit_reset"))}
              aria-label={t("rail.edit_reset")}
              onClick={() => resetEditTransform()}
            >
              <Icon name="stretch" size={14} />
            </button>
          </div>
        )}
        {mode === "paint" && (
          <div
            className="artifact-sub-tools"
            data-testid="artifact-paint-tools"
            role="toolbar"
            aria-label={t("rail.paint_tools")}
          >
            <span className="artifact-sub-sep" aria-hidden />
            <button
              type="button"
              className={"artifact-tool-btn" + (paintTool === "brush" ? " is-on" : "")}
              data-testid="artifact-paint-brush"
              {...tipBind(t("rail.paint_brush"))}
              aria-label={t("rail.paint_brush")}
              aria-pressed={paintTool === "brush"}
              onClick={() => setPaintToolMode("brush")}
            >
              <Icon name="pencil" size={15} />
            </button>
            <button
              type="button"
              className={"artifact-tool-btn" + (paintTool === "erase" ? " is-on" : "")}
              data-testid="artifact-paint-erase"
              {...tipBind(t("rail.paint_erase"))}
              aria-label={t("rail.paint_erase")}
              aria-pressed={paintTool === "erase"}
              onClick={() => setPaintToolMode("erase")}
            >
              <Icon name="x" size={15} />
            </button>
            {BRUSH_SIZES.map((size) => (
              <button
                key={size}
                type="button"
                className={"artifact-tool-btn artifact-brush-size" + (brushSize === size ? " is-on" : "")}
                data-testid={`artifact-brush-${size}`}
                {...tipBind(t("rail.paint_size", { size }))}
                aria-label={t("rail.paint_size", { size })}
                aria-pressed={brushSize === size}
                onClick={() => setBrush(size)}
              >
                <span
                  className="artifact-brush-dot"
                  style={{ width: Math.max(4, size / 4), height: Math.max(4, size / 4) }}
                />
              </button>
            ))}
            <button
              type="button"
              className="artifact-tool-btn"
              data-testid="artifact-paint-clear"
              {...tipBind(t("rail.paint_clear"))}
              aria-label={t("rail.paint_clear")}
              onClick={() => clearMask()}
            >
              <Icon name="trash" size={15} />
            </button>
          </div>
        )}
        <span className="artifact-sub-sep" aria-hidden />
        <button
          type="button"
          className={"artifact-tool-btn" + (grid ? " is-on" : "")}
          data-testid="artifact-grid-toggle"
          aria-pressed={grid}
          {...tipBind(t("rail.grid_toggle"))}
          aria-label={t("rail.grid_toggle")}
          onClick={() => setGrid((v) => !v)}
        >
          <Icon name="table" size={15} />
        </button>
        <button
          type="button"
          className={"artifact-tool-btn" + (fitMode ? " is-on" : "")}
          data-testid="artifact-zoom-fit"
          {...tipBind(t("rail.zoom_fit"))}
          aria-label={t("rail.zoom_fit")}
          onClick={() => zoomToFit()}
        >
          <Icon name="stretch" size={14} />
        </button>
        <button
          type="button"
          className={"artifact-tool-btn" + (!fitMode && scalePct === 100 ? " is-on" : "")}
          data-testid="artifact-zoom-100"
          {...tipBind(t("rail.zoom_100"))}
          aria-label={t("rail.zoom_100")}
          onClick={() => zoomToActual()}
        >
          <span className="artifact-zoom-100-label">1:1</span>
        </button>
        <button
          type="button"
          className="artifact-tool-btn"
          data-testid="artifact-zoom-out"
          {...tipBind(t("rail.zoom_out"))}
          aria-label={t("rail.zoom_out")}
          onClick={() => {
            sceneRef.current?.app?.tree?.zoom?.("out");
            syncScaleLabel(false);
          }}
        >
          <Icon name="minus" size={14} />
        </button>
        <div className="artifact-zoom-wrap" ref={menuRef}>
          <button
            type="button"
            className="artifact-zoom-btn"
            data-testid="artifact-zoom"
            {...tipBind(t("rail.zoom_menu"))}
            aria-label={t("rail.zoom_menu")}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => {
              setFloatTip(null);
              setMenuOpen((v) => !v);
            }}
          >
            <span>{zoomLabel}</span>
            <Icon name="chevronDown" size={12} />
          </button>
          {menuOpen && (
            <div className="artifact-zoom-menu" role="listbox">
              {ZOOM_OPTIONS.map((opt) => {
                const label =
                  opt === "fit"
                    ? t("rail.zoom_fit")
                    : t("rail.zoom_pct", { pct: Math.round(opt * 100) });
                const active =
                  opt === "fit"
                    ? fitMode
                    : !fitMode && Math.abs(scalePct - Math.round(opt * 100)) <= 2;
                return (
                  <button
                    key={String(opt)}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={"artifact-zoom-option" + (active ? " is-active" : "")}
                    onClick={() => {
                      applyZoom(opt);
                      setMenuOpen(false);
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <button
          type="button"
          className="artifact-tool-btn"
          data-testid="artifact-zoom-in"
          {...tipBind(t("rail.zoom_in"))}
          aria-label={t("rail.zoom_in")}
          onClick={() => {
            sceneRef.current?.app?.tree?.zoom?.("in");
            syncScaleLabel(false);
          }}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      {floatTip &&
        createPortal(
          <div
            className="artifact-canvas-floating-tip"
            role="tooltip"
            style={{ left: floatTip.x, top: floatTip.y }}
          >
            {floatTip.text}
          </div>,
          document.body,
        )}
    </div>
  );
}
