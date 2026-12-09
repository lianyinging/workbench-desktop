import { useRef } from "react";
import {
  applyPaneWidths,
  artifactRailMax,
  ARTIFACT_RAIL_W_MIN,
  NAV_W_MAX,
  NAV_W_MIN,
  RAIL_W_MAX,
  RAIL_W_MIN,
  readPaneWidth,
} from "../paneWidths";

type Edge = "nav" | "rail" | "artifact-rail";

/**
 * Pane divider hit target. Drag horizontally to resize nav or right rail.
 * Visual: the vertical line deepens on hover / while dragging.
 */
export function PaneResizeHandle({
  edge,
  label,
}: {
  edge: Edge;
  label: string;
}) {
  const dragging = useRef(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = true;
    e.currentTarget.classList.add("is-dragging");
    document.body.classList.add("pane-resizing");

    const startX = e.clientX;
    // Prefer live layout width so the first drag doesn't jump from a stored default
    // (artifact rail especially starts as CSS `min(62vw, 960px)` until resized).
    const liveNav =
      document.querySelector<HTMLElement>(".sidebar")?.getBoundingClientRect().width;
    const liveRail = e.currentTarget.parentElement?.getBoundingClientRect().width;
    const startNav = liveNav && liveNav > 0 ? liveNav : readPaneWidth("nav");
    const startRail = liveRail && liveRail > 0 ? liveRail : readPaneWidth("rail");
    const startArtifact = liveRail && liveRail > 0 ? liveRail : readPaneWidth("artifactRail");

    const onMove = (ev: PointerEvent) => {
      if (!dragging.current) return;
      const dx = ev.clientX - startX;
      if (edge === "nav") {
        applyPaneWidths({ nav: Math.min(NAV_W_MAX, Math.max(NAV_W_MIN, startNav + dx)) });
      } else if (edge === "rail") {
        // Rail sits on the right: drag left (negative dx) → wider rail.
        applyPaneWidths({ rail: Math.min(RAIL_W_MAX, Math.max(RAIL_W_MIN, startRail - dx)) });
      } else {
        applyPaneWidths({
          artifactRail: Math.min(
            artifactRailMax(),
            Math.max(ARTIFACT_RAIL_W_MIN, startArtifact - dx),
          ),
        });
      }
    };

    const onUp = (ev: PointerEvent) => {
      dragging.current = false;
      document.body.classList.remove("pane-resizing");
      try {
        e.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        /* already released */
      }
      e.currentTarget.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div
      className={"pane-resize-handle pane-resize-" + edge}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      data-testid={"pane-resize-" + edge}
      onPointerDown={onPointerDown}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 24 : 12;
        if (edge === "nav") {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            applyPaneWidths({ nav: readPaneWidth("nav") - step });
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            applyPaneWidths({ nav: readPaneWidth("nav") + step });
          }
        } else {
          const key = edge === "rail" ? "rail" : "artifactRail";
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            applyPaneWidths(
              key === "rail"
                ? { rail: readPaneWidth("rail") + step }
                : { artifactRail: readPaneWidth("artifactRail") + step },
            );
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            applyPaneWidths(
              key === "rail"
                ? { rail: readPaneWidth("rail") - step }
                : { artifactRail: readPaneWidth("artifactRail") - step },
            );
          }
        }
      }}
    />
  );
}
