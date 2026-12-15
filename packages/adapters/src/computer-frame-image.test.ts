// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { encodeComputerStreamImage } from "./computer-frame-image.js";

describe("encodeComputerStreamImage", () => {
  it("transcodes large PNG observations into compact JPEG bytes", async () => {
    const width = 320;
    const height = 240;
    const raw = Buffer.alloc(width * height * 3);
    for (let i = 0; i < raw.length; i += 3) {
      raw[i] = (i * 17) & 0xff;
      raw[i + 1] = (i * 31) & 0xff;
      raw[i + 2] = (i * 53) & 0xff;
    }
    const largePng = await sharp(raw, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(largePng.byteLength).toBeGreaterThan(24 * 1024);

    const encoded = await encodeComputerStreamImage({
      frameId: "f-1",
      capturedAt: "2026-12-15T12:00:00.000Z",
      mimeType: "image/png",
      image: largePng,
      width,
      height,
    });
    expect(encoded).not.toBeNull();
    expect(encoded?.mimeType).toBe("image/jpeg");
    expect(encoded?.bytes.byteLength).toBeLessThan(largePng.byteLength);
  });

  it("keeps small valid PNGs as PNG and rejects mismatched dimensions or corrupt payloads", async () => {
    const tinyPng = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 40, b: 80 } },
    })
      .png()
      .toBuffer();
    const kept = await encodeComputerStreamImage({
      frameId: "f-small",
      capturedAt: "2026-12-15T12:00:00.000Z",
      mimeType: "image/png",
      image: tinyPng,
      width: 8,
      height: 8,
    });
    expect(kept?.mimeType).toBe("image/png");
    expect(Buffer.from(kept!.bytes)).toEqual(tinyPng);

    expect(
      await encodeComputerStreamImage({
        frameId: "f-bad-dims",
        capturedAt: "2026-12-15T12:00:00.000Z",
        mimeType: "image/png",
        image: tinyPng,
        width: 16,
        height: 8,
      }),
    ).toBeNull();

    expect(
      await encodeComputerStreamImage({
        frameId: "f-bad-bytes",
        capturedAt: "2026-12-15T12:00:00.000Z",
        mimeType: "image/png",
        image: Uint8Array.from([1, 2, 3]),
        width: 8,
        height: 8,
      }),
    ).toBeNull();
  });
});
