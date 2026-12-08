/**
 * Port of flowgame WorkforceGoalMentionTextarea editor helpers (goalMentionEditor.ts).
 * Plain text keeps `@filename` tokens; chips are atomic contentEditable=false spans.
 *
 * Blink parks the caret at the visual EOL after a trailing CE=false chip. flowgame
 * solves this with a real trailing space after `@name` — we do the same (no ZWSP/pad).
 */

export const MENTION_CHIP_CLASS = "composer-mention-chip";
/** Force-run `/skill` chip — same CE=false atomic pill as file mentions. */
export const SKILL_CHIP_CLASS = "composer-skill-chip";

export type MentionAttachment = {
  name: string;
  path: string;
  /** Hover image preview for image chips in the composer draft. */
  imagePreviewUrl?: string;
};

export type MentionSegment =
  | { type: "text"; value: string }
  | { type: "mention"; attachment: MentionAttachment }
  | { type: "skill"; name: string };

function isChipSeg(seg: MentionSegment): boolean {
  return seg.type === "mention" || seg.type === "skill";
}

/** Longest resolved attachment name that is an exact match or prefix of `@token`. */
export function longestAttachmentPrefix(
  token: string,
  attachments: MentionAttachment[],
): { att: MentionAttachment; rest: string } | null {
  let best: MentionAttachment | null = null;
  for (const att of attachments) {
    if (token === att.name || token.startsWith(att.name)) {
      if (!best || att.name.length > best.name.length) best = att;
    }
  }
  if (!best) return null;
  return { att: best, rest: token.slice(best.name.length) };
}

export function parsePlainToSegments(
  text: string,
  attachments: MentionAttachment[],
  skillName?: string | null,
): MentionSegment[] {
  const segments: MentionSegment[] = [];
  let from = 0;
  // Landed force-run skill: leading `/name` or `/name ` (same rule as Composer prefixIntact).
  if (skillName) {
    const token = `/${skillName}`;
    if (text === token || text.startsWith(`${token} `)) {
      segments.push({ type: "skill", name: skillName });
      from = token.length;
    }
  }
  const rest = text.slice(from);
  const re = /@([^\s@]+)/g;
  let last = 0;
  let match: RegExpExecArray | null = re.exec(rest);
  while (match) {
    if (match.index > last) segments.push({ type: "text", value: rest.slice(last, match.index) });
    const token = match[1];
    const hit = longestAttachmentPrefix(token, attachments);
    if (hit) {
      segments.push({ type: "mention", attachment: hit.att });
      // IME / linearization may glue extra chars onto `@name` (`name.htmldd`).
      if (hit.rest) segments.push({ type: "text", value: hit.rest });
    } else {
      segments.push({ type: "text", value: match[0] });
    }
    last = match.index + match[0].length;
    match = re.exec(rest);
  }
  if (last < rest.length) segments.push({ type: "text", value: rest.slice(last) });
  return normalizeChipGapSegments(segments);
}

/**
 * Keep exactly one space between consecutive chips so the caret has a real
 * landing (margin alone is not editable — Blink paints the caret under the pills).
 */
function normalizeChipGapSegments(segments: MentionSegment[]): MentionSegment[] {
  const out: MentionSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.type === "text" && /^\s*$/.test(seg.value)) {
      const prev = out[out.length - 1];
      const next = segments[i + 1];
      if (prev && isChipSeg(prev) && next && isChipSeg(next)) {
        out.push({ type: "text", value: " " });
        continue;
      }
    }
    if (isChipSeg(seg) && out[out.length - 1] && isChipSeg(out[out.length - 1])) {
      out.push({ type: "text", value: " " });
    }
    out.push(seg);
  }
  return out;
}

/**
 * Solo " " before the first chip — line-start caret home. Not part of plain text
 * (serialize / offsets skip it); without it setStartBefore(chip) paints under the pill.
 */
function isLeadingChipLanding(node: Node | null, root: HTMLElement): boolean {
  return (
    !!node &&
    node.parentNode === root &&
    node === root.firstChild &&
    node.nodeType === Node.TEXT_NODE &&
    (node.textContent || "").replace(/\u200B/g, "") === " " &&
    isChipNode(node.nextSibling)
  );
}

export function serializeEditorContent(root: HTMLElement): string {
  let out = "";
  const nodes = Array.from(root.childNodes);
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.nodeType === Node.TEXT_NODE) {
      if (isLeadingChipLanding(node, root)) continue;
      const raw = (node.textContent || "").replace(/\u200B/g, "");
      // Persist a single space between chips (caret landing); drop empties only.
      if (
        raw === "" &&
        isChipNode(nodes[i - 1] ?? null) &&
        isChipNode(nodes[i + 1] ?? null)
      ) {
        continue;
      }
      out += raw;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      // Drop leftover caret-pad spans from earlier experiments.
      if (el.classList.contains("composer-mention-chip-pad")) continue;
      if (el.classList.contains(SKILL_CHIP_CLASS)) {
        const name = el.dataset.skillName || "";
        if (name) out += `/${name}`;
      } else if (el.classList.contains(MENTION_CHIP_CLASS)) {
        const name = el.dataset.mentionName || "";
        if (name) out += `@${name}`;
      } else if (el.tagName === "BR") {
        out += "\n";
      } else if (el.tagName === "DIV" || el.tagName === "P") {
        if (out && !out.endsWith("\n")) out += "\n";
        out += serializeEditorContent(el);
      } else {
        out += (el.textContent || "").replace(/\u200B/g, "");
      }
    }
  }
  return out;
}

/**
 * Real space before the first chip, between chips, and after the last chip so the
 * caret is never stuck under a CE=false pill (flowgame: `@name ` / `@a @b `).
 */
export function ensureTrailingCaretLanding(root: HTMLElement) {
  // Remove legacy ZWSP / pad nodes left from earlier caret experiments.
  for (const node of Array.from(root.childNodes)) {
    if (
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).classList.contains("composer-mention-chip-pad")
    ) {
      node.remove();
      continue;
    }
    if (
      node.nodeType === Node.TEXT_NODE &&
      (node.textContent || "").replace(/\u200B/g, "") === "" &&
      (node.textContent || "").includes("\u200B")
    ) {
      node.remove();
    }
  }
  // Drop orphan line-start landings after the first chip is deleted — otherwise the
  // solo " " is no longer skipped by serialize and leaks into plain text / the caret.
  while (root.firstChild && root.firstChild.nodeType === Node.TEXT_NODE) {
    const raw = (root.firstChild.textContent || "").replace(/\u200B/g, "");
    if (!/^\s*$/.test(raw)) break;
    const next = root.firstChild.nextSibling;
    if (isChipNode(next)) {
      if (raw !== " ") root.firstChild.textContent = " ";
      break;
    }
    // Whitespace then more whitespace (ex-landing + inter-chip gap) → drop and retry.
    // Whitespace then real text / nothing → orphan landing; drop.
    root.firstChild.remove();
  }
  // Line-start landing before the first chip (not serialized into plain text).
  const first = root.firstChild;
  if (isChipNode(first)) {
    root.insertBefore(document.createTextNode(" "), first);
  } else if (
    first &&
    first.nodeType === Node.TEXT_NODE &&
    isChipNode(first.nextSibling)
  ) {
    const raw = (first.textContent || "").replace(/\u200B/g, "");
    if (/^\s*$/.test(raw) && raw !== " ") first.textContent = " ";
  }
  // Insert / normalize a single " " between every pair of adjacent chips.
  for (const node of Array.from(root.childNodes)) {
    if (!isChipNode(node)) continue;
    const next = node.nextSibling;
    if (isChipNode(next)) {
      root.insertBefore(document.createTextNode(" "), next);
      continue;
    }
    if (next && next.nodeType === Node.TEXT_NODE && isChipNode(next.nextSibling)) {
      const raw = (next.textContent || "").replace(/\u200B/g, "");
      // Only collapse whitespace-only gaps — never eat real text between chips.
      if (/^\s*$/.test(raw) && raw !== " ") next.textContent = " ";
    }
  }
  const last = root.lastChild;
  if (isChipNode(last)) {
    root.appendChild(document.createTextNode(" "));
  }
}

function appendTextWithBreaks(root: HTMLElement, text: string) {
  const parts = text.split("\n");
  parts.forEach((part, idx) => {
    if (part) root.appendChild(document.createTextNode(part));
    if (idx < parts.length - 1) root.appendChild(document.createElement("br"));
  });
}

export function renderSegmentsToEditor(
  root: HTMLElement,
  segments: MentionSegment[],
  createChip: (seg: Extract<MentionSegment, { type: "mention" }>) => HTMLElement,
  createSkillChip?: (name: string) => HTMLElement,
) {
  root.innerHTML = "";
  for (const seg of segments) {
    if (seg.type === "text") appendTextWithBreaks(root, seg.value);
    else if (seg.type === "skill") {
      root.appendChild(
        createSkillChip
          ? createSkillChip(seg.name)
          : (() => {
              const el = document.createElement("span");
              el.className = SKILL_CHIP_CLASS;
              el.contentEditable = "false";
              el.dataset.skillName = seg.name;
              el.textContent = `/${seg.name}`;
              return el;
            })(),
      );
    } else root.appendChild(createChip(seg));
  }
  ensureTrailingCaretLanding(root);
}

/**
 * Append mention chips without wiping the editor (avoids innerHTML rebuild stutter
 * on rapid paste). Returns how many chips were added.
 */
export function appendMentionChips(
  root: HTMLElement,
  items: MentionAttachment[],
  createChip: (seg: Extract<MentionSegment, { type: "mention" }>) => HTMLElement,
): number {
  if (!items.length) return 0;
  const plain = serializeEditorContent(root);
  const toAdd = items.filter((m) => m.name && !plain.includes(`@${m.name}`));
  if (!toAdd.length) return 0;
  // Drop a trailing space/ZWSP/pad so chips append cleanly.
  while (
    root.lastChild &&
    ((root.lastChild.nodeType === Node.TEXT_NODE &&
      /^\s*$/.test((root.lastChild.textContent || "").replace(/\u200B/g, ""))) ||
      (root.lastChild.nodeType === Node.ELEMENT_NODE &&
        (root.lastChild as HTMLElement).classList.contains("composer-mention-chip-pad")))
  ) {
    root.lastChild.remove();
  }
  for (const m of toAdd) {
    root.appendChild(createChip({ type: "mention", attachment: m }));
  }
  ensureTrailingCaretLanding(root);
  return toAdd.length;
}

export function attachmentsFromPlain(
  text: string,
  attachments: MentionAttachment[],
): MentionAttachment[] {
  return attachments.filter((a) => text.includes(`@${a.name}`));
}

export function getPlainTextOffset(root: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return serializeEditorContent(root).length;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return serializeEditorContent(root).length;

  let offset = 0;
  let done = false;

  function measureNode(node: Node): boolean {
    if (done) return true;
    // Leading line-start landing is not part of plain text.
    if (isLeadingChipLanding(node, root)) {
      if (node === range.startContainer) {
        done = true;
        return true;
      }
      return false;
    }
    if (node === range.startContainer) {
      if (node.nodeType === Node.TEXT_NODE) {
        const raw = node.textContent || "";
        offset += raw.slice(0, range.startOffset).replace(/\u200B/g, "").length;
        done = true;
        return true;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const children = Array.from(node.childNodes);
        for (let i = 0; i < range.startOffset && i < children.length; i++) measureNode(children[i]);
        done = true;
        return true;
      }
    }
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent || "").replace(/\u200B/g, "").length;
      return false;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node as HTMLElement;
    if (el.classList.contains("composer-mention-chip-pad")) return false;
    if (isChipNode(el)) {
      offset += chipPlainLength(el);
      return false;
    }
    if (el.tagName === "BR") {
      offset += 1;
      return false;
    }
    for (const child of Array.from(node.childNodes)) {
      if (measureNode(child)) return true;
    }
    return false;
  }

  for (const child of Array.from(root.childNodes)) {
    if (measureNode(child)) break;
  }
  return offset;
}

export function setPlainTextCursor(root: HTMLElement, offset: number) {
  const sel = window.getSelection();
  if (!sel) return;
  let remaining = Math.max(0, offset);
  let placed = false;

  function placeRange(range: Range) {
    sel!.removeAllRanges();
    sel!.addRange(range);
    placed = true;
  }

  function placeAfterChip(el: HTMLElement) {
    ensureTrailingCaretLanding(root);
    const range = document.createRange();
    const after = el.nextSibling;
    if (after && after.nodeType === Node.TEXT_NODE) {
      const text = after.textContent || "";
      if (text.startsWith(" ")) {
        // Between chips: sit at the *start* of the gap space (offset 0) so the
        // caret is not flush against the next pill. Trailing / before text: sit
        // after the space so typing continues past the chip.
        const beforeNextChip = text === " " && isChipNode(after.nextSibling);
        range.setStart(after, beforeNextChip ? 0 : 1);
      } else {
        range.setStart(after, 0);
      }
    } else if (after) {
      range.setStartBefore(after);
    } else {
      range.setStartAfter(el);
    }
    range.collapse(true);
    placeRange(range);
  }

  function walk(node: Node): boolean {
    if (placed) return true;
    if (node.nodeType === Node.TEXT_NODE) {
      // Line-start landing before first chip — not in plain offsets.
      if (isLeadingChipLanding(node, root)) {
        if (remaining === 0) {
          const range = document.createRange();
          range.setStart(node, 0);
          range.collapse(true);
          placeRange(range);
          return true;
        }
        return false;
      }
      const plain = (node.textContent || "").replace(/\u200B/g, "");
      const len = plain.length;
      if (remaining <= len) {
        const range = document.createRange();
        // Map plain offset into raw text (skip ZWSP).
        const raw = node.textContent || "";
        let plainSeen = 0;
        let rawIdx = 0;
        while (rawIdx < raw.length && plainSeen < remaining) {
          if (raw[rawIdx] !== "\u200B") plainSeen += 1;
          rawIdx += 1;
        }
        range.setStart(node, rawIdx);
        range.collapse(true);
        placeRange(range);
        return true;
      }
      remaining -= len;
      return false;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node as HTMLElement;
    if (el.classList.contains("composer-mention-chip-pad")) return false;
    if (isChipNode(el)) {
      const len = chipPlainLength(el);
      if (remaining === 0) {
        // Prefer the gap space before this pill over setStartBefore
        // (which tucks the caret under the chip's left edge).
        const prev = el.previousSibling;
        const range = document.createRange();
        if (
          prev &&
          prev.nodeType === Node.TEXT_NODE &&
          (prev.textContent || "").endsWith(" ")
        ) {
          // Leading landing: offset 0 (left of space). Inter-chip: also 0 of " ".
          range.setStart(prev, (prev.textContent || "").length - 1);
        } else {
          range.setStartBefore(el);
        }
        range.collapse(true);
        placeRange(range);
        return true;
      }
      if (remaining <= len) {
        placeAfterChip(el);
        return true;
      }
      remaining -= len;
      return false;
    }
    if (el.tagName === "BR") {
      if (remaining <= 0) {
        const range = document.createRange();
        range.setStartBefore(el);
        range.collapse(true);
        placeRange(range);
        return true;
      }
      if (remaining <= 1) {
        const range = document.createRange();
        range.setStartAfter(el);
        range.collapse(true);
        placeRange(range);
        return true;
      }
      remaining -= 1;
      return false;
    }
    if (el.tagName === "DIV" || el.tagName === "P") {
      for (const child of Array.from(el.childNodes)) {
        if (walk(child)) return true;
      }
      return false;
    }
    for (const child of Array.from(el.childNodes)) {
      if (walk(child)) return true;
    }
    return false;
  }

  for (const child of Array.from(root.childNodes)) {
    if (walk(child)) return;
  }
  if (!placed) {
    ensureTrailingCaretLanding(root);
    const range = document.createRange();
    const last = root.lastChild;
    if (last && last.nodeType === Node.TEXT_NODE) {
      const t = last.textContent || "";
      range.setStart(last, t.startsWith(" ") ? 1 : t.length);
      range.collapse(true);
    } else {
      range.selectNodeContents(root);
      range.collapse(false);
    }
    placeRange(range);
  }
}

function isChipNode(node: Node | null): node is HTMLElement {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as HTMLElement;
  return el.classList.contains(MENTION_CHIP_CLASS) || el.classList.contains(SKILL_CHIP_CLASS);
}

/** Walk up from a selection node to a chip inside `root`. */
export function chipContainingNode(node: Node | null, root: HTMLElement): HTMLElement | null {
  let n: Node | null = node;
  while (n && n !== root) {
    if (isChipNode(n)) return n;
    n = n.parentNode;
  }
  return null;
}

function isIgnorableText(node: Node | null): boolean {
  return (
    !!node &&
    node.nodeType === Node.TEXT_NODE &&
    (node.textContent || "").replace(/\u200B/g, "").length === 0
  );
}

function skipEmptyText(node: Node | null, dir: "prev" | "next"): Node | null {
  let n = node;
  while (
    isIgnorableText(n) ||
    (n &&
      n.nodeType === Node.ELEMENT_NODE &&
      (n as HTMLElement).classList.contains("composer-mention-chip-pad"))
  ) {
    n = dir === "prev" ? n!.previousSibling : n!.nextSibling;
  }
  return n;
}

function chipPlainLength(el: HTMLElement): number {
  if (el.classList.contains(SKILL_CHIP_CLASS)) {
    const name = el.dataset.skillName || "";
    return name ? name.length + 1 : 0; // `/name`
  }
  const name = el.dataset.mentionName || "";
  return name ? name.length + 1 : 0; // `@name`
}

/** Chip whose plain-text token ends exactly at `plainOffset`. */
export function findChipEndingAt(root: HTMLElement, plainOffset: number): HTMLElement | null {
  let offset = 0;
  for (const node of Array.from(root.childNodes)) {
    if (
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).classList.contains("composer-mention-chip-pad")
    ) {
      continue;
    }
    if (isLeadingChipLanding(node, root)) continue;
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent || "").replace(/\u200B/g, "").length;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    if (isChipNode(el)) {
      offset += chipPlainLength(el);
      if (offset === plainOffset) return el;
      continue;
    }
    if (el.tagName === "BR") offset += 1;
  }
  return null;
}

/** Chip whose plain-text token starts exactly at `plainOffset`. */
export function findChipStartingAt(root: HTMLElement, plainOffset: number): HTMLElement | null {
  let offset = 0;
  for (const node of Array.from(root.childNodes)) {
    if (
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).classList.contains("composer-mention-chip-pad")
    ) {
      continue;
    }
    if (isLeadingChipLanding(node, root)) continue;
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent || "").replace(/\u200B/g, "").length;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    if (isChipNode(el)) {
      if (offset === plainOffset) return el;
      offset += chipPlainLength(el);
      continue;
    }
    if (el.tagName === "BR") offset += 1;
  }
  return null;
}

/** Plain-text `[start, end)` of a chip node in `root`'s serialization. */
export function chipPlainSpan(
  root: HTMLElement,
  chip: HTMLElement,
): { start: number; end: number } | null {
  let offset = 0;
  for (const node of Array.from(root.childNodes)) {
    if (
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).classList.contains("composer-mention-chip-pad")
    ) {
      continue;
    }
    if (isLeadingChipLanding(node, root)) continue;
    if (node === chip) {
      const len = chipPlainLength(chip);
      return { start: offset, end: offset + len };
    }
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent || "").replace(/\u200B/g, "").length;
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as HTMLElement;
    if (isChipNode(el)) offset += chipPlainLength(el);
    else if (el.tagName === "BR") offset += 1;
  }
  return null;
}

/**
 * Remove a chip from the DOM. Returns the plain caret offset where the chip
 * started — caller MUST place the caret there (Blink keeps the old pixel
 * position after a CE=false node is removed, which looks like a floating caret).
 */
export function removeChipFromEditor(root: HTMLElement, chip: HTMLElement): number {
  const span = chipPlainSpan(root, chip);
  const caret = span?.start ?? getPlainTextOffset(root);
  chip.remove();
  ensureTrailingCaretLanding(root);
  return Math.max(0, Math.min(caret, serializeEditorContent(root).length));
}

/**
 * Move caret across an adjacent chip (ArrowLeft/ArrowRight).
 * Browsers cannot step into contentEditable=false chips, so jump to the chip edge
 * (not `cur ± len` — a trailing landing space after the chip would skew that).
 */
export function moveCaretAcrossAdjacentChip(
  root: HTMLElement,
  direction: "left" | "right",
): number | null {
  const chip =
    direction === "left" ? findChipBeforeCursor(root) : findChipAfterCursor(root);
  if (!chip) return null;
  const span = chipPlainSpan(root, chip);
  if (!span || span.end <= span.start) return null;
  const next = direction === "left" ? span.start : span.end;
  setPlainTextCursor(root, next);
  return next;
}

/**
 * Chip immediately before the caret (Backspace target).
 */
export function findChipBeforeCursor(root: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return null;

  const inside = chipContainingNode(range.startContainer, root);
  if (inside) return inside;

  const { startContainer, startOffset } = range;
  if (startContainer === root && startOffset > 0) {
    const prev = skipEmptyText(root.childNodes[startOffset - 1], "prev");
    if (isChipNode(prev)) return prev;
  }
  if (startContainer.nodeType === Node.TEXT_NODE) {
    const text = startContainer.textContent || "";
    const before = text.slice(0, startOffset).replace(/\u200B/g, "");
    if (before.length === 0 || /^\s+$/.test(before)) {
      const prev = skipEmptyText(startContainer.previousSibling, "prev");
      if (isChipNode(prev)) return prev;
    }
  }

  return findChipEndingAt(root, getPlainTextOffset(root));
}

/**
 * Chip immediately after the caret (Delete target).
 */
export function findChipAfterCursor(root: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!range.collapsed) return null;

  const inside = chipContainingNode(range.startContainer, root);
  if (inside) return inside;

  const { startContainer, startOffset } = range;
  if (startContainer === root) {
    const next = skipEmptyText(root.childNodes[startOffset] ?? null, "next");
    if (isChipNode(next)) return next;
  }
  if (startContainer.nodeType === Node.TEXT_NODE) {
    const text = startContainer.textContent || "";
    const after = text.slice(startOffset).replace(/\u200B/g, "");
    if (startOffset >= text.length || after.length === 0 || /^\s+$/.test(after)) {
      const next = skipEmptyText(startContainer.nextSibling, "next");
      if (isChipNode(next)) return next;
    }
  }

  return findChipStartingAt(root, getPlainTextOffset(root));
}

/**
 * Active `@query` at caret, or null.
 */
export function findMentionAt(
  cursor: number,
  text: string,
  committed?: Iterable<string> | MentionAttachment[],
): { start: number; query: string } | null {
  const committedList: MentionAttachment[] = committed
    ? Array.from(committed as Iterable<string | MentionAttachment>).map((item) =>
        typeof item === "string" ? { name: item, path: item } : item,
      )
    : [];

  if (committedList.length) {
    let offset = 0;
    for (const seg of parsePlainToSegments(text, committedList)) {
      if (seg.type === "mention") {
        const start = offset;
        const end = offset + seg.attachment.name.length + 1;
        if (cursor > start && cursor <= end) return null;
        offset = end;
      } else {
        offset += seg.value.length;
      }
    }
  }

  const before = text.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;

  if (at > 0 && /[A-Za-z0-9_]/.test(before[at - 1] || "")) {
    let chipEnd = false;
    if (committedList.length) {
      let offset = 0;
      for (const seg of parsePlainToSegments(text, committedList)) {
        if (seg.type === "mention") {
          offset += seg.attachment.name.length + 1;
          if (at === offset) {
            chipEnd = true;
            break;
          }
        } else {
          offset += seg.value.length;
        }
      }
    }
    if (!chipEnd) return null;
  }

  if (committedList.length) {
    let offset = 0;
    for (const seg of parsePlainToSegments(text, committedList)) {
      if (seg.type === "mention") {
        if (at === offset) return null;
        offset += seg.attachment.name.length + 1;
      } else {
        offset += seg.value.length;
      }
    }
  }

  const query = before.slice(at + 1);
  if (/[\s\n]/.test(query)) return null;
  if (query.length > 0 && cursor === at + 1 + query.length) {
    const next = text[cursor];
    if (next !== undefined && /\s/.test(next)) return null;
  }
  return { start: at, query };
}
