// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { ComputerObservation } from "@orkbot/adapter-kit";
import { COMPUTER_FRAME_MAX_BYTES, COMPUTER_FRAME_MAX_PIXELS } from "@orkbot/contracts";

/** Inspect encoded dimensions before a native client allocates decoded image memory. */
export async function validComputerFrameImage(observation: ComputerObservation): Promise<boolean> {
  try {
    const { default: sharp } = await import("sharp");
    const metadata = await sharp(observation.image, {
      limitInputPixels: COMPUTER_FRAME_MAX_PIXELS,
      failOn: "error",
      animated: true,
    }).metadata();
    return (
      metadata.format === (observation.mimeType === "image/png" ? "png" : "jpeg") &&
      metadata.width === observation.width &&
      metadata.height === observation.height &&
      (metadata.pages ?? 1) === 1
    );
  } catch {
    return false;
  }
}

const STREAM_JPEG_TRANSCODE_THRESHOLD_BYTES = 24 * 1024;

/**
 * Validate frame geometry and transcode large PNG desktop captures into compact JPEG bytes
 * for low-latency WebSocket streaming, falling back cleanly to the validated input bytes.
 */
export async function encodeComputerStreamImage(
  observation: ComputerObservation,
): Promise<{ mimeType: "image/jpeg" | "image/png"; bytes: Uint8Array } | null> {
  if (
    (observation.mimeType !== "image/png" && observation.mimeType !== "image/jpeg") ||
    !observation.image.byteLength ||
    observation.image.byteLength > COMPUTER_FRAME_MAX_BYTES ||
    observation.width * observation.height > COMPUTER_FRAME_MAX_PIXELS ||
    ![observation.width, observation.height].every(
      (value) => Number.isSafeInteger(value) && value > 0 && value <= 16_384,
    )
  ) {
    return null;
  }
  if (!(await validComputerFrameImage(observation))) return null;
  if (
    observation.mimeType === "image/png" &&
    observation.image.byteLength > STREAM_JPEG_TRANSCODE_THRESHOLD_BYTES
  ) {
    try {
      const { default: sharp } = await import("sharp");
      const jpeg = await sharp(observation.image, {
        limitInputPixels: COMPUTER_FRAME_MAX_PIXELS,
        failOn: "error",
      })
        .jpeg({ quality: 78, chromaSubsampling: "4:2:0" })
        .toBuffer();
      if (
        jpeg.byteLength > 0 &&
        jpeg.byteLength < observation.image.byteLength &&
        jpeg.byteLength <= COMPUTER_FRAME_MAX_BYTES
      ) {
        return { mimeType: "image/jpeg", bytes: jpeg };
      }
    } catch {
      // Fall back to validated PNG bytes below when sharp transcoding fails.
    }
  }
  return { mimeType: observation.mimeType, bytes: observation.image };
}
