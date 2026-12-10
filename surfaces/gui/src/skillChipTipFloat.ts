/** Floating skill-description tip — body + position:fixed so overflow parents can't clip it. */

const TIP_CLASS = "skill-chip-tip-float";
const TIP_NEED = 96; // min px above chip before we prefer flipping below

let activeTip: HTMLElement | null = null;
let activeAnchor: HTMLElement | null = null;

function placeTip(tip: HTMLElement, anchor: HTMLElement) {
  if (!anchor.isConnected) return;
  const rect = anchor.getBoundingClientRect();
  const above = rect.top;
  const below = window.innerHeight - rect.bottom;
  const flip = above < TIP_NEED && below > above;

  // Measure after attach; width capped in CSS too.
  tip.style.maxWidth = `${Math.min(360, window.innerWidth - 16)}px`;
  tip.style.visibility = "hidden";
  tip.style.display = "block";
  const tipRect = tip.getBoundingClientRect();
  const width = tipRect.width || Math.min(360, window.innerWidth - 16);
  const height = tipRect.height || 40;

  const chipMid = rect.left + rect.width / 2;
  let left = chipMid - width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  tip.style.left = `${left}px`;
  tip.style.width = `${width}px`;
  // Keep the caret aimed at the chip even when the tip was horizontally clamped.
  const arrowLeft = Math.max(12, Math.min(chipMid - left, width - 12));
  tip.style.setProperty("--skill-tip-arrow-left", `${arrowLeft}px`);

  if (flip) {
    tip.style.top = `${rect.bottom + 8}px`;
    tip.style.bottom = "auto";
    tip.classList.add("is-below");
    tip.classList.remove("is-above");
  } else {
    // Prefer above: pin bottom edge just over the chip.
    const bottom = window.innerHeight - rect.top + 8;
    // If still overflows the top, push down just enough.
    const topEdge = window.innerHeight - bottom - height;
    if (topEdge < 8) {
      tip.style.top = `8px`;
      tip.style.bottom = "auto";
    } else {
      tip.style.bottom = `${bottom}px`;
      tip.style.top = "auto";
    }
    tip.classList.add("is-above");
    tip.classList.remove("is-below");
  }
  tip.style.visibility = "visible";
}

function hideTip() {
  if (activeTip) {
    activeTip.remove();
    activeTip = null;
  }
  activeAnchor = null;
  window.removeEventListener("scroll", hideTip, true);
  window.removeEventListener("resize", hideTip);
}

/** Show a body-fixed tip for `anchor`. Returns cleanup (also runs on leave/scroll). */
export function showSkillChipTip(anchor: HTMLElement, text: string): () => void {
  const tipText = (text || "").trim();
  if (!tipText || !anchor.isConnected) return () => undefined;

  hideTip();

  const tip = document.createElement("span");
  tip.className = TIP_CLASS;
  tip.setAttribute("aria-hidden", "true");
  tip.textContent = tipText;
  document.body.appendChild(tip);
  activeTip = tip;
  activeAnchor = anchor;
  placeTip(tip, anchor);
  tip.classList.add("is-visible");

  window.addEventListener("scroll", hideTip, true);
  window.addEventListener("resize", hideTip);

  return hideTip;
}

/** Wire mouseenter/leave on a chip element. */
export function bindSkillChipTip(chip: HTMLElement, text: string): () => void {
  const tipText = (text || "").trim();
  if (!tipText) return () => undefined;

  const onEnter = () => {
    showSkillChipTip(chip, tipText);
  };
  const onLeave = () => {
    if (activeAnchor === chip) hideTip();
  };
  chip.addEventListener("mouseenter", onEnter);
  chip.addEventListener("mouseleave", onLeave);
  return () => {
    chip.removeEventListener("mouseenter", onEnter);
    chip.removeEventListener("mouseleave", onLeave);
    if (activeAnchor === chip) hideTip();
  };
}
