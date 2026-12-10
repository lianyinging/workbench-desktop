/**
 * Native contentEditable draft with inline `@file` chips (flowgame WorkforceGoalMentionTextarea).
 * Plain `@name` + attachments[]; chips are contentEditable=false spans — no Lexical.
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { fileTypeIconUrl } from "../fileIcons";
import {
  MENTION_CHIP_CLASS,
  SKILL_CHIP_CLASS,
  appendMentionChips,
  attachmentsFromPlain,
  ensureTrailingCaretLanding,
  findChipAfterCursor,
  findChipBeforeCursor,
  getPlainTextOffset,
  moveCaretAcrossAdjacentChip,
  parsePlainToSegments,
  removeChipFromEditor,
  renderSegmentsToEditor,
  serializeEditorContent,
  setPlainTextCursor,
  type MentionAttachment,
  type MentionSegment,
} from "../composerMentionEditor";
import { skillChipTip, skillDisplayTitle } from "../skillDisplay";
import { bindSkillChipTip } from "../skillChipTipFloat";
import { OPEN_ARTIFACT_EVENT } from "./Markdown";

function isOpenableMentionPath(path?: string): path is string {
  return !!path && !path.startsWith("media:") && !path.startsWith("inline:");
}

function openInAppPreview(path: string) {
  window.dispatchEvent(new CustomEvent(OPEN_ARTIFACT_EVENT, { detail: { path } }));
}

function createSkillChipElement(name: string, onRemove?: (chip: HTMLElement) => void): HTMLElement {
  const chip = document.createElement("span");
  chip.className = SKILL_CHIP_CLASS;
  chip.contentEditable = "false";
  chip.dataset.skillName = name;

  const lead = document.createElement("button");
  lead.type = "button";
  lead.className = "composer-mention-chip-lead";
  lead.setAttribute("aria-label", "Remove");
  lead.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  lead.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onRemove?.(chip);
  });

  const icoWrap = document.createElement("span");
  icoWrap.className = "composer-mention-chip-ico";
  icoWrap.textContent = "/";
  const xSwap = document.createElement("span");
  xSwap.className = "composer-mention-chip-x";
  xSwap.textContent = "×";
  lead.append(icoWrap, xSwap);

  const label = document.createElement("span");
  label.className = "composer-mention-chip-label";
  label.textContent = skillDisplayTitle(name);

  chip.append(lead, label);

  // Body-fixed tip — draft / cabin overflow would clip an absolute child tip.
  const tipText = skillChipTip(name);
  if (tipText) bindSkillChipTip(chip, tipText);
  return chip;
}

export type ComposerMentionDraftHandle = {
  focus: () => void;
  getCaretOffset: () => number;
  getElement: () => HTMLDivElement | null;
  /** Insert chips at the caret (in-place DOM append — no full wipe). */
  insertMentions: (items: MentionAttachment[]) => boolean;
};

type Props = {
  text: string;
  mentions: MentionAttachment[];
  /** Landed "/" force-run skill — rendered as an inline chip like `@file`. */
  skillName?: string | null;
  placeholder?: string;
  ariaLabel?: string;
  caretHint?: number | null;
  onCaretHintApplied?: () => void;
  onChange: (text: string, mentions: MentionAttachment[]) => void;
  onCaretChange?: (offset: number) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (e: React.ClipboardEvent<HTMLDivElement>) => void;
  onRemoveMention?: (path: string) => void;
  onRemoveSkill?: () => void;
};

function syncEmptyAttr(el: HTMLElement | null, empty: boolean) {
  if (!el) return;
  el.setAttribute("data-empty", empty ? "1" : "0");
}

/** Hover preview box ≈ max-height + padding + gap — flip above/below like transcript chips. */
const CHIP_IMAGE_PREVIEW_NEED = 240;

function createChipElement(
  seg: Extract<MentionSegment, { type: "mention" }>,
  onRemove?: (chip: HTMLElement) => void,
  onOpen?: (path: string) => void,
): HTMLElement {
  const att = seg.attachment;
  const chip = document.createElement("span");
  chip.className = MENTION_CHIP_CLASS;
  chip.contentEditable = "false";
  chip.dataset.mentionName = att.name;
  chip.dataset.mentionPath = att.path;
  // Path stays on data-mention-path / title — no hover tip float on landed chips.
  // Image chips use a visual preview instead of the native title.
  if (att.imagePreviewUrl) {
    chip.classList.add("has-image-preview");
  } else if (att.path && !att.path.startsWith("media:")) {
    chip.title = att.path;
  }

  const lead = document.createElement("button");
  lead.type = "button";
  lead.className = "composer-mention-chip-lead";
  lead.setAttribute("aria-label", "Remove");
  lead.addEventListener("mousedown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
  });
  lead.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    // Pass this chip node (not path) so duplicate `@name` pills remove the clicked one.
    onRemove?.(chip);
  });

  const icoWrap = document.createElement("span");
  icoWrap.className = "composer-mention-chip-ico";
  const url = fileTypeIconUrl(att.name);
  if (url) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    img.draggable = false;
    icoWrap.appendChild(img);
  } else {
    icoWrap.textContent = "📄";
  }
  const xSwap = document.createElement("span");
  xSwap.className = "composer-mention-chip-x";
  xSwap.textContent = "×";
  lead.append(icoWrap, xSwap);

  const label = document.createElement("span");
  label.className = "composer-mention-chip-label";
  label.textContent = att.name;
  if (isOpenableMentionPath(att.path) && onOpen) {
    label.style.cursor = "pointer";
    label.addEventListener("mousedown", (ev) => {
      // Keep draft focus; don't move caret into the CE=false chip.
      ev.preventDefault();
      ev.stopPropagation();
    });
    label.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onOpen(att.path);
    });
  }

  chip.append(lead, label);

  if (att.imagePreviewUrl) {
    // Float on document.body with position:fixed — the draft CE uses overflow:hidden
    // (autogrow), which would clip an absolute preview inside the chip.
    const preview = document.createElement("span");
    preview.className = "composer-chip-image-preview";
    preview.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.src = att.imagePreviewUrl;
    img.alt = "";
    img.draggable = false;
    preview.appendChild(img);
    const place = () => {
      if (!chip.isConnected) return;
      const rect = chip.getBoundingClientRect();
      const above = rect.top;
      const below = window.innerHeight - rect.bottom;
      const flip = above < CHIP_IMAGE_PREVIEW_NEED && below > above;
      const width = Math.min(220, window.innerWidth * 0.6);
      let left = rect.right - width;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      preview.style.left = `${left}px`;
      preview.style.width = `${width}px`;
      if (flip) {
        preview.style.top = `${rect.bottom + 8}px`;
        preview.style.bottom = "auto";
      } else {
        preview.style.bottom = `${window.innerHeight - rect.top + 8}px`;
        preview.style.top = "auto";
      }
    };
    const hide = () => {
      preview.classList.remove("is-visible");
      preview.remove();
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
    const show = () => {
      if (!chip.isConnected) return;
      if (!preview.isConnected) document.body.appendChild(preview);
      place();
      preview.classList.add("is-visible");
      window.addEventListener("scroll", hide, true);
      window.addEventListener("resize", hide);
    };
    chip.addEventListener("mouseenter", show);
    chip.addEventListener("mouseleave", hide);
  }

  return chip;
}

export const ComposerMentionDraft = forwardRef<ComposerMentionDraftHandle, Props>(
  function ComposerMentionDraft(props, ref) {
    const rootRef = useRef<HTMLDivElement | null>(null);
    const internal = useRef(false);
    const lastEmitted = useRef(props.text);
    /** Last known plain caret — used by focus() so picker clicks don't park at EOL. */
    const caretRef = useRef(0);
    /** Survives the post-hint props rebuild when the live selection is gone. */
    const pendingCaretRef = useRef<number | null>(null);
    /** Ignore selectionchange until this time — jsdom/focus churn reports 0/EOL. */
    const ignoreSelUntilRef = useRef(0);
    const mentionsRef = useRef(props.mentions);
    mentionsRef.current = props.mentions;
    const onChangeRef = useRef(props.onChange);
    onChangeRef.current = props.onChange;
    const onRemoveRef = useRef(props.onRemoveMention);
    onRemoveRef.current = props.onRemoveMention;
    const onRemoveSkillRef = useRef(props.onRemoveSkill);
    onRemoveSkillRef.current = props.onRemoveSkill;
    const skillNameRef = useRef(props.skillName);
    skillNameRef.current = props.skillName;
    const onCaretRef = useRef(props.onCaretChange);
    onCaretRef.current = props.onCaretChange;

    const noteCaret = useCallback((offset: number) => {
      caretRef.current = offset;
      onCaretRef.current?.(offset);
    }, []);

    const placeCaret = useCallback(
      (offset: number) => {
        const root = rootRef.current;
        if (!root) return;
        setPlainTextCursor(root, offset);
        noteCaret(offset);
        // Hold long enough for picker click + React layout + one rAF.
        ignoreSelUntilRef.current = performance.now() + 120;
      },
      [noteCaret],
    );

    const emitFromDom = useCallback(() => {
      const root = rootRef.current;
      if (!root) return;
      ensureTrailingCaretLanding(root);
      const plain = serializeEditorContent(root);
      // Prefer live chip nodes over name-only filter so duplicate `@name` pills
      // each keep their own path, and a removed pill drops only itself.
      const chipNodes = Array.from(root.querySelectorAll(`.${MENTION_CHIP_CLASS}`)) as HTMLElement[];
      const merged: MentionAttachment[] = [];
      for (const el of chipNodes) {
        const name = el.dataset.mentionName || "";
        const path = el.dataset.mentionPath || name;
        if (!name) continue;
        if (!merged.some((m) => m.path === path && m.name === name)) {
          const known = mentionsRef.current.find((m) => m.path === path || m.name === name);
          merged.push(known && known.path === path ? known : { name, path });
        }
      }
      // Keep non-chip mention refs only if still tokenized in plain (paste edge).
      for (const m of attachmentsFromPlain(plain, mentionsRef.current)) {
        if (!merged.some((x) => x.path === m.path || x.name === m.name)) merged.push(m);
      }
      lastEmitted.current = plain;
      mentionsRef.current = merged;
      syncEmptyAttr(root, plain.length === 0 && merged.length === 0);
      noteCaret(getPlainTextOffset(root));
      onChangeRef.current(plain, merged);
    }, [noteCaret]);

    const removeChipAndSync = useCallback(
      (chip: HTMLElement) => {
        const root = rootRef.current;
        if (!root || !root.contains(chip)) return;
        const wasSkill = chip.classList.contains(SKILL_CHIP_CLASS);
        internal.current = true;
        const nextCaret = removeChipFromEditor(root, chip);
        pendingCaretRef.current = nextCaret;
        emitFromDom();
        if (wasSkill) onRemoveSkillRef.current?.();
        // Blink leaves the caret at the old pixel X after CE=false removal —
        // always re-pin to the chip's former start (emitFromDom may have read a stale sel).
        placeCaret(nextCaret);
        requestAnimationFrame(() => {
          if (pendingCaretRef.current === nextCaret) {
            placeCaret(nextCaret);
            pendingCaretRef.current = null;
          }
          internal.current = false;
        });
      },
      [emitFromDom, placeCaret],
    );

    const openMentionPath = useCallback((path: string) => {
      if (!isOpenableMentionPath(path)) return;
      openInAppPreview(path);
    }, []);

    const makeChip = useCallback(
      (seg: Extract<MentionSegment, { type: "mention" }>) =>
        createChipElement(seg, (chip) => removeChipAndSync(chip), openMentionPath),
      [openMentionPath, removeChipAndSync],
    );

    const makeSkillChip = useCallback(
      (name: string) => createSkillChipElement(name, (chip) => removeChipAndSync(chip)),
      [removeChipAndSync],
    );

    const renderFromProps = useCallback(
      (cursor: number) => {
        const root = rootRef.current;
        if (!root) return;
        renderSegmentsToEditor(
          root,
          parsePlainToSegments(props.text, props.mentions, props.skillName),
          makeChip,
          makeSkillChip,
        );
        setPlainTextCursor(root, cursor);
        noteCaret(cursor);
        lastEmitted.current = props.text;
        syncEmptyAttr(
          root,
          !props.text.trim() && props.mentions.length === 0 && !props.skillName,
        );
      },
      [makeChip, makeSkillChip, noteCaret, props.mentions, props.skillName, props.text],
    );

    const insertMentions = useCallback(
      (items: MentionAttachment[]): boolean => {
        const root = rootRef.current;
        if (!root || !items.length) return false;
        internal.current = true;
        const added = appendMentionChips(root, items, makeChip);
        for (const m of items) {
          if (!mentionsRef.current.some((x) => x.path === m.path || x.name === m.name)) {
            mentionsRef.current = [...mentionsRef.current, m];
          }
        }
        const plain = serializeEditorContent(root);
        lastEmitted.current = plain;
        syncEmptyAttr(root, plain.length === 0 && mentionsRef.current.length === 0);
        placeCaret(plain.length);
        onChangeRef.current(plain, mentionsRef.current);
        requestAnimationFrame(() => {
          internal.current = false;
        });
        return added > 0 || items.every((m) => plain.includes(`@${m.name}`));
      },
      [makeChip, placeCaret],
    );

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          const root = rootRef.current;
          if (!root) return;
          root.focus();
          // Browser focus often parks CE caret at EOL — restore last known offset.
          const preferred = pendingCaretRef.current ?? caretRef.current;
          setPlainTextCursor(root, preferred);
          noteCaret(preferred);
        },
        getCaretOffset: () => {
          const root = rootRef.current;
          if (!root) return caretRef.current;
          if (document.activeElement === root) return getPlainTextOffset(root);
          return caretRef.current;
        },
        getElement: () => rootRef.current,
        insertMentions,
      }),
      [insertMentions, noteCaret],
    );

    // External rebuild: caretHint (@picker / restore / fallback).
    useLayoutEffect(() => {
      const hint = props.caretHint;
      if (hint == null) return;
      internal.current = true;
      pendingCaretRef.current = hint;
      renderFromProps(hint);
      const root = rootRef.current;
      root?.focus();
      placeCaret(hint);
      props.onCaretHintApplied?.();
      // Picker click / focus settle can move the caret after layout — pin again.
      // Skip if a newer placeCaret (e.g. set-draft / @pick) already replaced pending.
      requestAnimationFrame(() => {
        if (pendingCaretRef.current !== hint) {
          internal.current = false;
          return;
        }
        placeCaret(hint);
        internal.current = false;
        requestAnimationFrame(() => {
          if (pendingCaretRef.current === hint) pendingCaretRef.current = null;
        });
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.caretHint]);

    // External clear (send) when props empty and we didn't just emit that.
    useLayoutEffect(() => {
      if (props.caretHint != null) return;
      if (internal.current) return;
      if (props.text !== "" || props.mentions.length > 0) return;
      if (lastEmitted.current === "") return;
      internal.current = true;
      const root = rootRef.current;
      if (root) {
        root.innerHTML = "";
        lastEmitted.current = "";
        caretRef.current = 0;
        pendingCaretRef.current = null;
        syncEmptyAttr(root, true);
      }
      requestAnimationFrame(() => {
        internal.current = false;
      });
    }, [props.text, props.mentions, props.caretHint]);

    // Props → DOM only when external text diverges (DOM-first while typing).
    useLayoutEffect(() => {
      if (props.caretHint != null) return;
      if (internal.current) return;
      const root = rootRef.current;
      if (!root) return;
      if (serializeEditorContent(root) === props.text) {
        const segs = parsePlainToSegments(props.text, props.mentions, props.skillName);
        const chips =
          root.querySelectorAll(`.${MENTION_CHIP_CLASS}`).length +
          root.querySelectorAll(`.${SKILL_CHIP_CLASS}`).length;
        const expected = segs.filter((s) => s.type === "mention" || s.type === "skill").length;
        const expectedPreviews = props.mentions.filter((m) => m.imagePreviewUrl).length;
        const havePreviews = root.querySelectorAll(
          `.${MENTION_CHIP_CLASS}.has-image-preview`,
        ).length;
        if (chips === expected && havePreviews >= expectedPreviews) {
          // Re-pin after @pick when selection was lost (blur → offset reads as EOL).
          if (pendingCaretRef.current != null) {
            placeCaret(pendingCaretRef.current);
            // Keep pending until rAF in caretHint/set-draft clears it — clearing here
            // lets a bogus selectionchange zero the @ caret and close the picker.
          }
          syncEmptyAttr(
            root,
            !props.text.trim() && props.mentions.length === 0 && !props.skillName,
          );
          return;
        }
      }
      // Avoid wiping mid-type when last emit already matches (unless image previews still missing).
      if (lastEmitted.current === props.text && serializeEditorContent(root) === props.text) {
        const expectedPreviews = props.mentions.filter((m) => m.imagePreviewUrl).length;
        const havePreviews = root.querySelectorAll(
          `.${MENTION_CHIP_CLASS}.has-image-preview`,
        ).length;
        if (havePreviews >= expectedPreviews) return;
      }
      const cursor =
        pendingCaretRef.current != null
          ? pendingCaretRef.current
          : document.activeElement === root
            ? getPlainTextOffset(root)
            : caretRef.current;
      pendingCaretRef.current = null;
      internal.current = true;
      renderFromProps(cursor);
      requestAnimationFrame(() => {
        internal.current = false;
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.text, props.mentions, props.skillName]);

    useEffect(() => {
      syncEmptyAttr(
        rootRef.current,
        !props.text.trim() && props.mentions.length === 0 && !props.skillName,
      );
    }, [props.text, props.mentions.length, props.skillName]);

    // Mount: paint initial chips.
    useLayoutEffect(() => {
      renderFromProps(props.text.length);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Test / tooling bridge: dispatch `composer-set-draft` with `{ text }` on the editable.
    useEffect(() => {
      const root = rootRef.current;
      if (!root) return;
      const onSet = (ev: Event) => {
        const detail = (ev as CustomEvent<{ text?: string; caret?: number }>).detail;
        const text = String(detail?.text ?? "");
        const caret =
          typeof detail?.caret === "number"
            ? Math.max(0, Math.min(detail.caret, text.length))
            : text.length;
        internal.current = true;
        pendingCaretRef.current = caret;
        renderSegmentsToEditor(
          root,
          parsePlainToSegments(text, mentionsRef.current, skillNameRef.current),
          makeChip,
          makeSkillChip,
        );
        placeCaret(caret);
        lastEmitted.current = text;
        syncEmptyAttr(root, text.length === 0 && !skillNameRef.current);
        onChangeRef.current(text, attachmentsFromPlain(text, mentionsRef.current));
        requestAnimationFrame(() => {
          internal.current = false;
          requestAnimationFrame(() => {
            if (pendingCaretRef.current === caret) pendingCaretRef.current = null;
          });
        });
      };
      root.addEventListener("composer-set-draft", onSet as EventListener);
      return () => root.removeEventListener("composer-set-draft", onSet as EventListener);
    }, [makeChip, makeSkillChip, placeCaret]);

    return (
      <div
        ref={rootRef}
        className="composer-draft-input composer-mention-editor text-body"
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={props.ariaLabel}
        data-placeholder={props.placeholder || ""}
        data-empty={!props.text.trim() && props.mentions.length === 0 ? "1" : "0"}
        suppressContentEditableWarning
        onInput={() => {
          pendingCaretRef.current = null;
          internal.current = true;
          emitFromDom();
          requestAnimationFrame(() => {
            internal.current = false;
          });
        }}
        onKeyDown={(e) => {
          const root = rootRef.current;
          if (root && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.shiftKey) {
            const jumped = moveCaretAcrossAdjacentChip(
              root,
              e.key === "ArrowLeft" ? "left" : "right",
            );
            if (jumped != null) {
              e.preventDefault();
              noteCaret(jumped);
              return;
            }
          }
          if (root && e.key === "Backspace") {
            const chip = findChipBeforeCursor(root);
            if (chip) {
              e.preventDefault();
              removeChipAndSync(chip);
              return;
            }
          }
          if (root && e.key === "Delete") {
            const chip = findChipAfterCursor(root);
            if (chip) {
              e.preventDefault();
              removeChipAndSync(chip);
              return;
            }
          }
          props.onKeyDown?.(e);
        }}
        onPaste={props.onPaste}
        onKeyUp={() => {
          if (internal.current || pendingCaretRef.current != null) return;
          if (performance.now() < ignoreSelUntilRef.current) return;
          const root = rootRef.current;
          if (root && document.activeElement === root) noteCaret(getPlainTextOffset(root));
        }}
        onClick={() => {
          if (internal.current || pendingCaretRef.current != null) return;
          const root = rootRef.current;
          if (root) noteCaret(getPlainTextOffset(root));
        }}
      />
    );
  },
);
