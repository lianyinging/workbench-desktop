import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";

export type ImageZoom = "fit" | 0.25 | 0.5 | 1 | 1.5 | 2 | 3;

const ZOOM_OPTIONS: ImageZoom[] = ["fit", 0.25, 0.5, 1, 1.5, 2, 3];
const ZOOM_STEPS: number[] = [0.25, 0.5, 1, 1.5, 2, 3];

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

function snapZoom(raw: number): number {
  const clamped = Math.min(3, Math.max(0.25, raw));
  let best = ZOOM_STEPS[0]!;
  let bestDist = Math.abs(clamped - best);
  for (const step of ZOOM_STEPS) {
    const d = Math.abs(clamped - step);
    if (d < bestDist) {
      best = step;
      bestDist = d;
    }
  }
  return best;
}

/** Canvas-style image viewer: dotted grid workspace, white board, zoom + pan + grid toggle. */
export function ImageCanvasPreview({
  src,
  absPath,
}: {
  src?: string | null;
  absPath?: string | null;
}) {
  const { t } = useTranslation();
  const displaySrc = (src || "").trim() || localFileSrc(absPath);
  const [zoom, setZoom] = useState<ImageZoom>("fit");
  const [grid, setGrid] = useState(true);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [menuOpen, setMenuOpen] = useState(false);
  const [panning, setPanning] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    setZoom("fit");
    setNat({ w: 0, h: 0 });
  }, [displaySrc]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // Trackpad/mouse wheel zooms the canvas (design-tool style).
      e.preventDefault();
      const delta = e.deltaY > 0 ? -1 : 1;
      setZoom((prev) => {
        const cur = prev === "fit" ? 1 : Number(prev);
        let at = ZOOM_STEPS.indexOf(cur as (typeof ZOOM_STEPS)[number]);
        if (at < 0) {
          at = ZOOM_STEPS.reduce(
            (best, step, i) =>
              Math.abs(step - cur) < Math.abs(ZOOM_STEPS[best]! - cur) ? i : best,
            0,
          );
        }
        const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, at + delta))];
        return (next ?? 1) as ImageZoom;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const zoomLabel =
    zoom === "fit" ? t("rail.zoom_fit") : t("rail.zoom_pct", { pct: Math.round(zoom * 100) });

  const imgStyle =
    zoom === "fit" || !nat.w
      ? undefined
      : {
          width: nat.w * zoom,
          height: nat.h * zoom,
          maxWidth: "none" as const,
          maxHeight: "none" as const,
        };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Fit mode: no pan. Otherwise drag-scroll the canvas.
    if (zoom === "fit") return;
    const el = canvasRef.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    setPanning(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    const el = canvasRef.current;
    if (!pan || !el) return;
    el.scrollLeft = pan.left - (e.clientX - pan.x);
    el.scrollTop = pan.top - (e.clientY - pan.y);
  };

  const endPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panRef.current) return;
    panRef.current = null;
    setPanning(false);
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  return (
    <div
      ref={canvasRef}
      className={"artifact-canvas" + (grid ? " has-grid" : "") + (panning ? " is-panning" : "")}
      data-testid="artifact-image-canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
    >
      <div className={"artifact-board" + (zoom === "fit" ? " is-fit" : "")}>
        {displaySrc ? (
          <img
            className="artifact-image"
            src={displaySrc}
            alt=""
            draggable={false}
            style={imgStyle}
            onLoad={(e) => {
              const el = e.currentTarget;
              setNat({ w: el.naturalWidth, h: el.naturalHeight });
            }}
          />
        ) : (
          <div className="artifact-canvas-empty" aria-hidden>
            <Icon name="image" size={28} />
          </div>
        )}
      </div>
      <div
        className="artifact-canvas-tools"
        data-testid="artifact-canvas-tools"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className={"artifact-tool-btn" + (grid ? " is-on" : "")}
          data-testid="artifact-grid-toggle"
          aria-pressed={grid}
          title={t("rail.grid_toggle")}
          aria-label={t("rail.grid_toggle")}
          onClick={() => setGrid((v) => !v)}
        >
          <Icon name="table" size={15} />
        </button>
        <button
          type="button"
          className="artifact-tool-btn"
          data-testid="artifact-zoom-out"
          title={t("rail.zoom_pct", { pct: 50 })}
          aria-label="-"
          onClick={() =>
            setZoom((prev) => {
              if (prev === "fit") return 0.5;
              return snapZoom(prev / 1.25) as ImageZoom;
            })
          }
        >
          <Icon name="minus" size={14} />
        </button>
        <div className="artifact-zoom-wrap" ref={menuRef}>
          <button
            type="button"
            className="artifact-zoom-btn"
            data-testid="artifact-zoom"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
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
                return (
                  <button
                    key={String(opt)}
                    type="button"
                    role="option"
                    aria-selected={zoom === opt}
                    className={"artifact-zoom-option" + (zoom === opt ? " is-active" : "")}
                    onClick={() => {
                      setZoom(opt);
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
          title={t("rail.zoom_pct", { pct: 200 })}
          aria-label="+"
          onClick={() =>
            setZoom((prev) => {
              if (prev === "fit") return 1.5;
              return snapZoom(prev * 1.25) as ImageZoom;
            })
          }
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
    </div>
  );
}
