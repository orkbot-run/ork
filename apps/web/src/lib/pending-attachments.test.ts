// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractClipboardFiles,
  extractDroppedFiles,
  isFileDrag,
  isFilePaste,
  isLocalFileUriDrop,
  normalizeAttachmentFile,
  readDesktopClipboardImage,
  readDesktopDroppedFiles,
  revokePendingAttachmentPreviews,
} from "./pending-attachments.js";

function fileList(length: number) {
  return { length } as unknown as FileList;
}

function pasteData(files: number, itemKinds: string[] = []) {
  return {
    files: fileList(files),
    items: itemKinds.map((kind) => ({ kind })),
  } as unknown as DataTransfer;
}

function dragData(types: string[], itemKinds: string[] = []) {
  return {
    types,
    items: itemKinds.map((kind) => ({ kind })),
  } as unknown as DataTransfer;
}

describe("isFileDrag", () => {
  it("recognizes files advertised by the drag data", () => {
    expect(isFileDrag(dragData(["Files"]))).toBe(true);
  });

  it("recognizes file items when the Files type is not exposed", () => {
    expect(isFileDrag(dragData([], ["file"]))).toBe(true);
  });

  it("ignores text and other drags", () => {
    expect(isFileDrag(dragData(["text/plain"], ["string"]))).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});

describe("isFilePaste", () => {
  it("recognizes pasted files", () => {
    expect(isFilePaste(pasteData(1))).toBe(true);
  });

  it("ignores file-kind items when the file list is empty", () => {
    expect(isFilePaste(pasteData(0, ["file"]))).toBe(false);
  });

  it("ignores text-only pastes", () => {
    expect(isFilePaste(pasteData(0, ["string"]))).toBe(false);
    expect(isFilePaste(null)).toBe(false);
    expect(isFilePaste(undefined)).toBe(false);
  });
});

describe("revokePendingAttachmentPreviews", () => {
  it("revokes each preview URL and skips entries without one", () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    revokePendingAttachmentPreviews([{ previewUrl: "blob:a" }, {}, { previewUrl: "blob:b" }]);
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledWith("blob:a");
    expect(revoke).toHaveBeenCalledWith("blob:b");
    revoke.mockRestore();
  });
});

describe("extractClipboardFiles and extractDroppedFiles", () => {
  afterEach(() => {
    delete (window as { orkbotDesktop?: unknown }).orkbotDesktop;
  });

  it("extracts PNG screenshot files from clipboardData.items when files is empty and names unnamed screenshots", () => {
    const unnamed = new File([new Uint8Array([1, 2, 3])], "", { type: "image/png" });
    const clipboardData = {
      files: [] as unknown as FileList,
      items: [{ kind: "file", getAsFile: () => unnamed }],
    } as unknown as DataTransfer;

    expect(isFilePaste(clipboardData)).toBe(true);
    const extracted = extractClipboardFiles(clipboardData);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]!.name).toBe("pasted-image.png");
    expect(extracted[0]!.type).toBe("image/png");
  });

  it("preserves existing File instance identity when name is non-empty", () => {
    const named = new File(["hello"], "notes.txt", { type: "text/plain" });
    expect(normalizeAttachmentFile(named)).toBe(named);
  });

  it("extracts dropped files from dataTransfer.items when files is empty", () => {
    const file = new File(["pdf"], "report.pdf", { type: "application/pdf" });
    const dataTransfer = {
      files: [] as unknown as FileList,
      items: [{ kind: "file", getAsFile: () => file }],
    } as unknown as DataTransfer;

    expect(extractDroppedFiles(dataTransfer)).toEqual([file]);
  });

  it("reads native desktop clipboard image when available", async () => {
    (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
      clipboard: {
        readImage: vi.fn(async () => ({
          name: "pasted-image.png",
          mimeType: "image/png",
          dataBase64: btoa("PNGDATA"),
        })),
      },
    };

    const file = await readDesktopClipboardImage();
    expect(file).not.toBeNull();
    expect(file!.name).toBe("pasted-image.png");
    expect(file!.type).toBe("image/png");
    expect(file!.size).toBe(7);
  });

  it("returns null safely when desktop clipboard bridge is unavailable or fails", async () => {
    expect(await readDesktopClipboardImage()).toBeNull();
    (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
      clipboard: {
        readImage: vi.fn(async () => {
          throw new Error("clipboard busy");
        }),
      },
    };
    expect(await readDesktopClipboardImage()).toBeNull();
  });

  it("decodes dropped files returned by the native desktop files bridge", async () => {
    const readDrop = vi.fn(async () => [
      {
        name: "photo.png",
        mimeType: "image/png",
        dataBase64: btoa("PNG"),
      },
      {
        name: "report.pdf",
        mimeType: "application/pdf",
        dataBase64: btoa("PDFDATA"),
      },
    ]);
    (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
      files: {
        onDrop: () => () => {},
        readDrop,
      },
    };

    const files = await readDesktopDroppedFiles("drop-123");
    expect(readDrop).toHaveBeenCalledWith("drop-123");
    expect(files).toHaveLength(2);
    expect(files[0]!.name).toBe("photo.png");
    expect(files[0]!.type).toBe("image/png");
    expect(files[0]!.size).toBe(3);
    expect(files[1]!.name).toBe("report.pdf");
    expect(files[1]!.type).toBe("application/pdf");
    expect(files[1]!.size).toBe(7);
  });

  it("detects local file:// URI drops without intercepting web links or plain text", () => {
    const makeUriTransfer = (types: string[], map: Record<string, string>) =>
      ({
        types,
        getData: (type: string) => map[type] ?? "",
      }) as unknown as DataTransfer;

    expect(
      isLocalFileUriDrop(
        makeUriTransfer(["text/uri-list"], {
          "text/uri-list": "# comment\r\nfile:///home/user/pic.png\r\n",
        }),
      ),
    ).toBe(true);
    expect(
      isLocalFileUriDrop(
        makeUriTransfer(["text/uri-list"], { "text/plain": "file:///home/user/pic.png" }),
      ),
    ).toBe(true);
    expect(
      isLocalFileUriDrop(
        makeUriTransfer(["text/uri-list"], { "text/uri-list": "https://example.com/pic.png" }),
      ),
    ).toBe(false);
    expect(
      isLocalFileUriDrop(makeUriTransfer(["text/plain"], { "text/plain": "file:///tmp/a.png" })),
    ).toBe(false);
  });
});
