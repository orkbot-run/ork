// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { attachmentExtensionForMimeType } from "@orkbot/core";
import { useEffect, useRef } from "react";
import { desktopBridge } from "./desktop";

export type PendingAttachmentPreview = {
  previewUrl?: string;
};

export function normalizeAttachmentFile(file: File, index = 0): File {
  if (file.name.trim().length > 0) return file;
  const mimeType = file.type || "image/png";
  const isImage = mimeType.startsWith("image/");
  const ext = attachmentExtensionForMimeType(mimeType) || (isImage ? ".png" : ".bin");
  const prefix = isImage ? "pasted-image" : "pasted-file";
  const suffix = index > 0 ? `-${index + 1}` : "";
  return new File([file], `${prefix}${suffix}${ext}`, {
    type: file.type,
    lastModified: file.lastModified,
  });
}

function extractFilesFromTransfer(
  data: Pick<DataTransfer, "files" | "items"> | null | undefined,
): File[] {
  if (!data) return [];
  const direct = Array.from(data.files ?? []).filter((file): file is File => Boolean(file));
  if (direct.length > 0) {
    return direct.map((file, index) => normalizeAttachmentFile(file, index));
  }
  const fromItems: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file" || typeof item.getAsFile !== "function") continue;
    const file = item.getAsFile();
    if (file) fromItems.push(normalizeAttachmentFile(file, fromItems.length));
  }
  return fromItems;
}

export function extractClipboardFiles(
  clipboardData: Pick<DataTransfer, "files" | "items"> | null | undefined,
): File[] {
  return extractFilesFromTransfer(clipboardData);
}

export function extractDroppedFiles(
  dataTransfer: Pick<DataTransfer, "files" | "items"> | null | undefined,
): File[] {
  return extractFilesFromTransfer(dataTransfer);
}

export function isFileDrag(dataTransfer: Pick<DataTransfer, "types" | "items"> | null): boolean {
  if (!dataTransfer) return false;
  return (
    Array.from(dataTransfer.types).includes("Files") ||
    Array.from(dataTransfer.items).some((item) => item.kind === "file")
  );
}

export function isFilePaste(
  clipboardData: Pick<DataTransfer, "files" | "items"> | null | undefined,
): boolean {
  if (!clipboardData) return false;
  // Require real files in FileList or item.getAsFile(); browsers advertising empty
  // file-kind items without getAsFile must not intercept native text paste.
  return (clipboardData.files?.length ?? 0) > 0 || extractClipboardFiles(clipboardData).length > 0;
}

export function isLocalFileUriDrop(
  dataTransfer: Pick<DataTransfer, "types" | "getData"> | null | undefined,
): boolean {
  if (!dataTransfer || typeof dataTransfer.getData !== "function") return false;
  const types = Array.from(dataTransfer.types ?? []);
  const uriList = dataTransfer.getData("text/uri-list");
  if (
    uriList
      .split(/\r?\n/)
      .map((line) => line.trim())
      .some((line) => line.length > 0 && !line.startsWith("#") && line.startsWith("file://"))
  ) {
    return true;
  }
  if (types.includes("text/uri-list") || types.includes("text/x-moz-url")) {
    const plain = dataTransfer.getData("text/plain");
    return plain
      .split(/\r?\n/)
      .map((line) => line.trim())
      .some((line) => line.startsWith("file://"));
  }
  return false;
}

function decodeDesktopBinaryFile(
  item: { name: string; mimeType: string; dataBase64: string },
  fallbackName: string,
): File | null {
  if (!item?.dataBase64) return null;
  const raw = atob(item.dataBase64);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    bytes[index] = raw.charCodeAt(index);
  }
  return new File([bytes], item.name || fallbackName, {
    type: item.mimeType || undefined,
  });
}

export async function readDesktopClipboardImage(): Promise<File | null> {
  const readImage = desktopBridge()?.clipboard?.readImage;
  if (!readImage) return null;
  try {
    const image = await readImage();
    if (!image) return null;
    return decodeDesktopBinaryFile(
      { ...image, mimeType: image.mimeType || "image/png" },
      "pasted-image.png",
    );
  } catch {
    return null;
  }
}

export async function readDesktopDroppedFiles(dropId: string): Promise<File[]> {
  const readDrop = desktopBridge()?.files?.readDrop;
  if (!readDrop) return [];
  try {
    const dropped = await readDrop(dropId);
    if (!Array.isArray(dropped)) return [];
    const files: File[] = [];
    for (let index = 0; index < dropped.length; index += 1) {
      const file = decodeDesktopBinaryFile(dropped[index]!, `dropped-file-${index + 1}`);
      if (file) files.push(file);
    }
    return files;
  } catch {
    return [];
  }
}

export function revokePendingAttachmentPreviews(
  attachments: readonly PendingAttachmentPreview[],
): void {
  for (const attachment of attachments) {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? (result.split(",")[1] ?? "") : result;
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

/** Release the latest previews when the shell leaves, including space remounts. */
export function usePendingAttachmentPreviewCleanup(
  attachments: readonly PendingAttachmentPreview[],
): void {
  const latest = useRef(attachments);
  latest.current = attachments;
  useEffect(() => () => revokePendingAttachmentPreviews(latest.current), []);
}
