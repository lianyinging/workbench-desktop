import { describe, expect, it } from "vitest";
import { filePathsFromClipboard, pathFromFileUrl, splitPasteFiles } from "./attach";

describe("pathFromFileUrl", () => {
  it("decodes macOS file URLs", () => {
    expect(pathFromFileUrl("file:///Users/me/ws/%E6%B5%8B%E8%AF%95.txt")).toBe(
      "/Users/me/ws/测试.txt",
    );
  });

  it("strips Windows drive slash", () => {
    expect(pathFromFileUrl("file:///C:/Users/me/a.txt")).toBe("C:/Users/me/a.txt");
  });

  it("rejects non-file URLs", () => {
    expect(pathFromFileUrl("https://example.com/a.txt")).toBeNull();
  });
});

describe("filePathsFromClipboard", () => {
  it("reads text/uri-list from Finder-style copy", () => {
    const dt = {
      getData: (type: string) =>
        type === "text/uri-list"
          ? "file:///Users/me/a.txt\n#comment\nfile:///Users/me/b.pdf\n"
          : "",
    } as DataTransfer;
    expect(filePathsFromClipboard(dt)).toEqual(["/Users/me/a.txt", "/Users/me/b.pdf"]);
  });
});

describe("splitPasteFiles", () => {
  it("does not also media-attach when uri-list already covers the paste", () => {
    const blob = new File(["hi"], "测试.txt", { type: "text/plain" });
    const { pathMentions, media, imagePaths } = splitPasteFiles([blob], ["/Users/me/ws/测试.txt"]);
    expect(pathMentions).toEqual(["/Users/me/ws/测试.txt"]);
    expect(media).toEqual([]);
    expect(imagePaths).toEqual([]);
  });

  it("inlines on-disk images as media (paste = access, not a workspace path chip)", () => {
    const img = Object.assign(new File([new Uint8Array([1])], "a.png", { type: "image/png" }), {
      path: "/Users/me/a.png",
    });
    const { pathMentions, media, imagePaths } = splitPasteFiles([img], []);
    expect(pathMentions).toEqual([]);
    expect(media).toEqual([img]);
    expect(imagePaths).toEqual([]);
  });

  it("keeps path-less screenshots as media", () => {
    const img = new File([new Uint8Array([1])], "a.png", { type: "image/png" });
    const { pathMentions, media, imagePaths } = splitPasteFiles([img], []);
    expect(pathMentions).toEqual([]);
    expect(media).toEqual([img]);
    expect(imagePaths).toEqual([]);
  });

  it("routes uri-list-only image paths to imagePaths for byte load", () => {
    const { pathMentions, media, imagePaths } = splitPasteFiles([], ["/Users/me/Desktop/shot.png"]);
    expect(pathMentions).toEqual([]);
    expect(media).toEqual([]);
    expect(imagePaths).toEqual(["/Users/me/Desktop/shot.png"]);
  });
});
