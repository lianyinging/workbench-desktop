import { describe, expect, it } from "vitest";
import {
  MENTION_CHIP_CLASS,
  attachmentsFromPlain,
  findChipAfterCursor,
  findChipBeforeCursor,
  findMentionAt,
  getPlainTextOffset,
  appendMentionChips,
  moveCaretAcrossAdjacentChip,
  parsePlainToSegments,
  removeChipFromEditor,
  renderSegmentsToEditor,
  serializeEditorContent,
  setPlainTextCursor,
} from "./composerMentionEditor";

function mountEditor(html: string) {
  const root = document.createElement("div");
  root.contentEditable = "true";
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function makeChip(seg: { type: "mention"; attachment: { name: string; path: string } }) {
  const chip = document.createElement("span");
  chip.className = MENTION_CHIP_CLASS;
  chip.dataset.mentionName = seg.attachment.name;
  chip.dataset.mentionPath = seg.attachment.path;
  chip.contentEditable = "false";
  return chip;
}

describe("composerMentionEditor", () => {
  it("parses @tokens into mention segments when attachment matches", () => {
    const atts = [{ name: "a.pdf", path: "/ws/a.pdf" }];
    const segs = parsePlainToSegments("see @a.pdf please", atts);
    expect(segs).toEqual([
      { type: "text", value: "see " },
      { type: "mention", attachment: atts[0] },
      { type: "text", value: " please" },
    ]);
  });

  it("parses a landed /skill as a skill chip segment", () => {
    const atts = [{ name: "a.pdf", path: "/ws/a.pdf" }];
    expect(parsePlainToSegments("/greet ", atts, "greet")).toEqual([
      { type: "skill", name: "greet" },
      { type: "text", value: " " },
    ]);
    expect(parsePlainToSegments("/greet say hi", atts, "greet")).toEqual([
      { type: "skill", name: "greet" },
      { type: "text", value: " say hi" },
    ]);
    expect(parsePlainToSegments("/greet @a.pdf", atts, "greet")).toEqual([
      { type: "skill", name: "greet" },
      { type: "text", value: " " },
      { type: "mention", attachment: atts[0] },
    ]);
  });

  it("keeps a single space between consecutive chips for caret landing", () => {
    const atts = [
      { name: "a.pdf", path: "/ws/a.pdf" },
      { name: "b.png", path: "/ws/b.png" },
    ];
    expect(parsePlainToSegments("@a.pdf @b.png", atts)).toEqual([
      { type: "mention", attachment: atts[0] },
      { type: "text", value: " " },
      { type: "mention", attachment: atts[1] },
    ]);
    expect(parsePlainToSegments("@a.pdf@b.png", atts)).toEqual([
      { type: "mention", attachment: atts[0] },
      { type: "text", value: " " },
      { type: "mention", attachment: atts[1] },
    ]);
  });

  it("recovers a chip when IME glues extra chars onto @name", () => {
    const atts = [{ name: "report.html", path: "/ws/report.html" }];
    const segs = parsePlainToSegments("嗯嗯@report.htmldd", atts);
    expect(segs).toEqual([
      { type: "text", value: "嗯嗯" },
      { type: "mention", attachment: atts[0] },
      { type: "text", value: "dd" },
    ]);
  });

  it("findMentionAt allows CJK before @ but blocks email-like tokens", () => {
    expect(findMentionAt(1, "@")).toEqual({ start: 0, query: "" });
    expect(findMentionAt(6, "see @x")).toEqual({ start: 4, query: "x" });
    expect(findMentionAt(3, "测试@")).toEqual({ start: 2, query: "" });
    expect(findMentionAt(4, "测试@a")).toEqual({ start: 2, query: "a" });
    expect(findMentionAt(3, "a@b")).toBeNull();
    expect(findMentionAt(6, "hello@")).toBeNull();
  });

  it("findMentionAt never re-matches a landed chip", () => {
    const committed = [{ name: "a.pdf", path: "/ws/a.pdf" }];
    expect(findMentionAt(6, "@a.pdf ", committed)).toBeNull();
    expect(findMentionAt(7, "@a.pdf ", committed)).toBeNull();
    expect(findMentionAt(6, "@a.pdf", committed)).toBeNull();
    expect(findMentionAt(12, "@a.pdfxx", committed)).toBeNull();
    expect(findMentionAt(7, "@a.pdf@", committed)).toEqual({ start: 6, query: "" });
    expect(findMentionAt(9, "@a.pdf@xy", committed)).toEqual({ start: 6, query: "xy" });
    expect(findMentionAt(3, "@ab", committed)).toEqual({ start: 0, query: "ab" });
    expect(findMentionAt(13, "see @a.pdf @x", committed)).toEqual({
      start: 11,
      query: "x",
    });
  });

  it("attachmentsFromPlain drops mentions removed from text", () => {
    const atts = [
      { name: "a.pdf", path: "/ws/a.pdf" },
      { name: "b.pdf", path: "/ws/b.pdf" },
    ];
    expect(attachmentsFromPlain("keep @a.pdf", atts)).toEqual([atts[0]]);
  });

  it("findChipBeforeCursor deletes chip instead of skipping it", () => {
    const root = mountEditor(
      `<span class="${MENTION_CHIP_CLASS}" data-mention-name="a.pdf"></span> `,
    );
    const chip = root.firstChild as HTMLElement;
    const space = root.lastChild as Text;
    placeCaret(space, 1);
    expect(findChipBeforeCursor(root)).toBe(chip);

    const inner = document.createElement("span");
    inner.textContent = "a.pdf";
    chip.appendChild(inner);
    placeCaret(inner.firstChild as Text, 2);
    expect(findChipBeforeCursor(root)).toBe(chip);
    root.remove();
  });

  it("findChipAfterCursor sees chip after caret / whitespace", () => {
    const root = mountEditor(
      `x<span class="${MENTION_CHIP_CLASS}" data-mention-name="a.pdf"></span>`,
    );
    placeCaret(root.firstChild as Text, 1);
    expect(findChipAfterCursor(root)?.dataset.mentionName).toBe("a.pdf");
    root.remove();
  });

  it("keeps a trailing space after a chip so caret clears the pill (flowgame)", () => {
    const root = mountEditor("");
    const att = { name: "a.pdf", path: "/ws/a.pdf" };
    renderSegmentsToEditor(root, [{ type: "mention", attachment: att }], makeChip);
    // leading landing + chip + trailing landing
    expect(root.childNodes.length).toBe(3);
    expect((root.childNodes[1] as HTMLElement).classList.contains(MENTION_CHIP_CLASS)).toBe(true);
    expect(root.lastChild?.textContent).toBe(" ");
    expect(serializeEditorContent(root)).toBe("@a.pdf ");
    setPlainTextCursor(root, "@a.pdf ".length);
    expect(getPlainTextOffset(root)).toBe("@a.pdf ".length);
    const sel = window.getSelection();
    expect(sel?.anchorNode?.nodeType).toBe(Node.TEXT_NODE);
    expect(sel?.anchorNode?.textContent).toBe(" ");
    expect(sel?.anchorOffset).toBe(1);
    root.remove();
  });

  it("appendMentionChips adds without wiping existing text", () => {
    const root = mountEditor("");
    root.appendChild(document.createTextNode("hi"));
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    const n = appendMentionChips(root, [a], makeChip);
    expect(n).toBe(1);
    expect(serializeEditorContent(root)).toBe("hi@a.pdf ");
    expect(root.querySelectorAll(`.${MENTION_CHIP_CLASS}`).length).toBe(1);
    expect(appendMentionChips(root, [a], makeChip)).toBe(0);
    root.remove();
  });

  it("removeChipFromEditor returns caret at the chip start (no floating gap)", () => {
    const root = mountEditor("");
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    const b = { name: "b.png", path: "/ws/b.png" };
    renderSegmentsToEditor(
      root,
      [
        { type: "mention", attachment: a },
        { type: "text", value: "cc" },
        { type: "mention", attachment: b },
      ],
      makeChip,
    );
    // @a.pdf cc @b.png␠
    const chips = root.querySelectorAll(`.${MENTION_CHIP_CLASS}`);
    expect(chips.length).toBe(2);
    setPlainTextCursor(root, serializeEditorContent(root).length);
    const caret = removeChipFromEditor(root, chips[1] as HTMLElement);
    expect(caret).toBe("@a.pdfcc".length);
    setPlainTextCursor(root, caret);
    expect(getPlainTextOffset(root)).toBe("@a.pdfcc".length);
    expect(serializeEditorContent(root)).toBe("@a.pdfcc ");
    expect(root.querySelectorAll(`.${MENTION_CHIP_CLASS}`).length).toBe(1);
    root.remove();
  });

  it("removing the first chip does not leave an orphan leading space in plain text", () => {
    const root = mountEditor("");
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    const b = { name: "b.png", path: "/ws/b.png" };
    renderSegmentsToEditor(
      root,
      [
        { type: "mention", attachment: a },
        { type: "mention", attachment: b },
      ],
      makeChip,
    );
    const first = root.querySelector(`.${MENTION_CHIP_CLASS}`) as HTMLElement;
    removeChipFromEditor(root, first);
    expect(serializeEditorContent(root)).toBe("@b.png ");
    expect(serializeEditorContent(root).startsWith(" ")).toBe(false);
    // Still has a (non-serialized) leading landing before the new first chip.
    expect(root.firstChild?.textContent).toBe(" ");
    expect((root.firstChild?.nextSibling as HTMLElement)?.classList.contains(MENTION_CHIP_CLASS)).toBe(
      true,
    );
    root.remove();
  });

  it("removing the only chip leaves an empty draft (no leftover space)", () => {
    const root = mountEditor("");
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    renderSegmentsToEditor(root, [{ type: "mention", attachment: a }], makeChip);
    removeChipFromEditor(root, root.querySelector(`.${MENTION_CHIP_CLASS}`) as HTMLElement);
    expect(serializeEditorContent(root)).toBe("");
    expect(root.textContent?.replace(/\u200B/g, "").trim()).toBe("");
    root.remove();
  });

  it("puts a leading space before the first chip so line-start caret is not under the pill", () => {
    const root = mountEditor("");
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    renderSegmentsToEditor(root, [{ type: "mention", attachment: a }], makeChip);
    const chip = root.querySelector(`.${MENTION_CHIP_CLASS}`) as HTMLElement;
    const lead = root.firstChild;
    expect(lead?.nodeType).toBe(Node.TEXT_NODE);
    expect(lead?.textContent).toBe(" ");
    expect(chip.previousSibling).toBe(lead);
    // Plain text must not start with the landing space.
    expect(serializeEditorContent(root)).toBe("@a.pdf ");
    setPlainTextCursor(root, 0);
    const sel = window.getSelection();
    expect(sel?.anchorNode).toBe(lead);
    expect(sel?.anchorOffset).toBe(0);
    expect(getPlainTextOffset(root)).toBe(0);
    root.remove();
  });

  it("puts a real space between chips so the caret is not under a pill", () => {
    const root = mountEditor("");
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    const b = { name: "b.png", path: "/ws/b.png" };
    renderSegmentsToEditor(
      root,
      [
        { type: "mention", attachment: a },
        { type: "mention", attachment: b },
      ],
      makeChip,
    );
    const chips = root.querySelectorAll(`.${MENTION_CHIP_CLASS}`);
    expect(chips.length).toBe(2);
    const gap = chips[0].nextSibling;
    expect(gap?.nodeType).toBe(Node.TEXT_NODE);
    expect(gap?.textContent).toBe(" ");
    expect(chips[1].previousSibling).toBe(gap);
    // Caret after first chip lands at start of the gap (not flush against chip b).
    setPlainTextCursor(root, "@a.pdf".length);
    const sel = window.getSelection();
    expect(sel?.anchorNode).toBe(gap);
    expect(sel?.anchorOffset).toBe(0);
    expect(serializeEditorContent(root)).toBe("@a.pdf @b.png ");
    root.remove();
  });

  it("ArrowLeft/Right jumps across an adjacent chip", () => {
    const root = mountEditor("");
    const a = { name: "a.pdf", path: "/ws/a.pdf" };
    const b = { name: "b.png", path: "/ws/b.png" };
    renderSegmentsToEditor(
      root,
      [
        { type: "text", value: "hi" },
        { type: "mention", attachment: a },
        { type: "text", value: "x" },
        { type: "mention", attachment: b },
      ],
      makeChip,
    );
    // Plain: hi@a.pdfx@b.png + trailing space
    setPlainTextCursor(root, serializeEditorContent(root).length);
    expect(moveCaretAcrossAdjacentChip(root, "left")).toBe("hi@a.pdfx".length);
    expect(getPlainTextOffset(root)).toBe("hi@a.pdfx".length);
    setPlainTextCursor(root, "hi@a.pdf".length);
    expect(moveCaretAcrossAdjacentChip(root, "left")).toBe("hi".length);
    setPlainTextCursor(root, "hi".length);
    expect(moveCaretAcrossAdjacentChip(root, "right")).toBe("hi@a.pdf".length);
    root.remove();
  });
});
