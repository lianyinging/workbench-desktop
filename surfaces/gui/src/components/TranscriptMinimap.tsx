// Wide-layout transcript outline (ref screenshots): collapsed = short dashes in the
// right gutter (图二); hover enlarges that same stack into a labeled float (图一).
// Hidden when the chat column is too narrow for a clear gutter beside the 768px column.

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const MARK = "[data-transcript-mark]";
/** Show when the scroll pane is wide enough for a gutter past the transcript column. */
const MIN_WIDTH = 900;
const PREVIEW_LEN = 42;

type Mark = {
  id: string;
  el: HTMLElement;
  preview: string;
  role: "user" | "assistant";
};

function readMark(el: HTMLElement, i: number): Mark {
  const id = el.dataset.transcriptMark || el.id || `m${i}`;
  const bubble = el.querySelector<HTMLElement>(".bubble-user");
  const isUser = el.classList.contains("self-end") || !!bubble;
  // Prefer the bubble body so hover meta (copy / time) never leaks into the outline.
  const raw = ((bubble || el).innerText || "").replace(/\s+/g, " ").trim();
  const preview = raw.length > PREVIEW_LEN ? raw.slice(0, PREVIEW_LEN).trimEnd() + "…" : raw || "…";
  return { id, el, preview, role: isUser ? "user" : "assistant" };
}

function sameMarkIds(a: Mark[], b: Mark[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false;
  return true;
}

export function TranscriptMinimap({
  scrollEl,
  refreshKey,
}: {
  scrollEl: HTMLElement | null;
  /** Remount / rescan when the transcript set changes. */
  refreshKey?: unknown;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [open, setOpen] = useState(false);
  const [hoverId, setHoverId] = useState<string | null>(null);
  // Exactly one active highlight (topmost intersecting mark) — never a multi-select glow.
  const intersectingRef = useRef<Set<string>>(new Set());
  const activeIdRef = useRef<string | null>(null);
  const marksRef = useRef<Mark[]>([]);
  marksRef.current = marks;
  const rowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const syncActiveClass = (id: string, on: boolean) => {
    rowRefs.current.get(id)?.classList.toggle("is-active", on);
  };

  const setActiveId = (id: string | null) => {
    if (activeIdRef.current === id) return;
    if (activeIdRef.current) syncActiveClass(activeIdRef.current, false);
    activeIdRef.current = id;
    if (id) syncActiveClass(id, true);
  };

  const recomputeActive = () => {
    let bestId: string | null = null;
    let bestTop = Infinity;
    for (const m of marksRef.current) {
      if (!intersectingRef.current.has(m.id)) continue;
      const top = m.el.getBoundingClientRect().top;
      if (top < bestTop) {
        bestTop = top;
        bestId = m.id;
      }
    }
    setActiveId(bestId);
  };

  // Width gate — only when there's room beside the centered transcript.
  useEffect(() => {
    if (!scrollEl) {
      setVisible(false);
      return;
    }
    const measure = () => setVisible(scrollEl.clientWidth >= MIN_WIDTH);
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(scrollEl);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [scrollEl]);

  // Collect message anchors inside the scroll pane (rAF-debounced; skip no-op id churn).
  useEffect(() => {
    if (!scrollEl || !visible) {
      setMarks([]);
      return;
    }
    let raf = 0;
    const apply = (next: Mark[]) => {
      setMarks((prev) => (sameMarkIds(prev, next) ? prev : next));
    };
    const scan = () => {
      const nodes = Array.from(scrollEl.querySelectorAll<HTMLElement>(MARK));
      // Outline is user turns only — assistant answers clutter the jump list.
      apply(nodes.map((el, i) => readMark(el, i)).filter((m) => m.role === "user"));
    };
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        scan();
      });
    };
    scan();
    // childList only — characterData from stream text would thrash every token.
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(schedule) : null;
    mo?.observe(scrollEl, { childList: true, subtree: true });
    return () => {
      mo?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollEl, visible, refreshKey]);

  // Track intersecting marks, but highlight only the topmost one in the viewport.
  useEffect(() => {
    if (!scrollEl || !visible || marks.length === 0) {
      intersectingRef.current = new Set();
      setActiveId(null);
      return;
    }
    const live = intersectingRef.current;
    live.clear();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.transcriptMark;
          if (!id) continue;
          if (e.isIntersecting) live.add(id);
          else live.delete(id);
        }
        recomputeActive();
      },
      { root: scrollEl, threshold: 0.12, rootMargin: "-8% 0px -12% 0px" },
    );
    for (const m of marks) io.observe(m.el);
    return () => {
      io.disconnect();
      live.clear();
      setActiveId(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollEl, visible, marks]);

  const jump = (m: Mark) => {
    m.el.scrollIntoView({ behavior: "smooth", block: "center" });
    setOpen(false);
    setHoverId(null);
  };

  // Show as soon as there is a user turn — waiting for 2+ hid the outline on short chats.
  if (!visible || marks.length < 1) return null;

  return (
    <nav
      className={"transcript-minimap" + (open ? " is-open" : "")}
      data-testid="transcript-minimap"
      aria-label={t("transcript.minimap_aria")}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => {
        setOpen(false);
        setHoverId(null);
      }}
    >
      {/* One stack: collapsed = dashes only; hover enlarges the same rows + labels. */}
      <div
        className="transcript-minimap-panel"
        data-testid="transcript-minimap-panel"
        role="list"
      >
        {marks.map((m) => (
          <button
            key={m.id}
            type="button"
            role="listitem"
            ref={(el) => {
              if (el) {
                rowRefs.current.set(m.id, el);
                el.classList.toggle("is-active", activeIdRef.current === m.id);
              } else rowRefs.current.delete(m.id);
            }}
            className={
              "transcript-minimap-row" +
              (hoverId === m.id ? " is-hover" : "") +
              (activeIdRef.current === m.id ? " is-active" : "")
            }
            aria-label={open ? undefined : t("transcript.minimap_jump")}
            title={open ? m.preview : undefined}
            onMouseEnter={() => setHoverId(m.id)}
            onClick={() => jump(m)}
          >
            <span className="transcript-minimap-preview">{m.preview}</span>
            <span className="transcript-minimap-dash" aria-hidden />
          </button>
        ))}
      </div>
    </nav>
  );
}
