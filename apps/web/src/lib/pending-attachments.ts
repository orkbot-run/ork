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

export async function readDesktopClipboardImage(): Promise<File | null> {
  const readImage = desktopBridge()?.clipboard?.readImage;
  if (!readImage) return null;
  try {
    const image = await readImage();
    if (!image?.dataBase64) return null;
    const raw = atob(image.dataBase64);
    const bytes = new Uint8Array(raw.length);
    for (let index = 0; index < raw.length; index += 1) {
      bytes[index] = raw.charCodeAt(index);
    }
    return new File([bytes], image.name || "pasted-image.png", {
      type: image.mimeType || "image/png",
    });
  } catch {
    return null;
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
