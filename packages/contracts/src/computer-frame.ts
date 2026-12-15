// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { z } from "zod";

export const COMPUTER_FRAME_MAX_BYTES = 6 * 1024 * 1024;
export const COMPUTER_FRAME_MAX_PIXELS = 64 * 1024 * 1024;
export const COMPUTER_FRAME_INTERVAL_MS = 500;
export const COMPUTER_STREAM_PATH = "/api/computer/stream";
export const COMPUTER_STREAM_MAX_FRAME_META_BYTES = 16 * 1024;

export const ComputerFrameIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const ComputerFrameSchema = z.object({
  id: ComputerFrameIdSchema,
  capturedAt: z.string().datetime().max(64),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  data: z.string().max(Math.ceil(COMPUTER_FRAME_MAX_BYTES / 3) * 4),
  width: z.number().int().positive().max(16_384),
  height: z.number().int().positive().max(16_384),
});
export type ComputerFrame = z.infer<typeof ComputerFrameSchema>;

const ComputerStreamSensitivitySchema = {
  sensitive: z.boolean().optional(),
  skillId: z.string().min(1).max(128).optional(),
};

export const ComputerStreamInputEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("key"),
    key: z.string().min(1).max(128),
    ...ComputerStreamSensitivitySchema,
  }),
  z.object({
    kind: z.literal("clipboard"),
    text: z.string().max(16 * 1024),
    ...ComputerStreamSensitivitySchema,
  }),
  z.object({
    kind: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(20).optional(),
    x: z.number().int().min(0).max(16_384).optional(),
    y: z.number().int().min(0).max(16_384).optional(),
    ...ComputerStreamSensitivitySchema,
  }),
  z.object({
    kind: z.literal("pointer"),
    x: z.number().int().min(0).max(16_384),
    y: z.number().int().min(0).max(16_384),
    button: z.enum(["left", "right"]).optional(),
    type: z.enum(["move", "down", "up", "click"]).optional(),
    ...ComputerStreamSensitivitySchema,
  }),
]);
export type ComputerStreamInputEvent = z.infer<typeof ComputerStreamInputEventSchema>;

export const ComputerStreamClientMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ack"),
    id: ComputerFrameIdSchema,
  }),
  z.object({
    type: z.literal("input"),
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    events: z.array(ComputerStreamInputEventSchema).min(1).max(32),
  }),
  z.object({
    type: z.literal("flush"),
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
]);
export type ComputerStreamClientMessage = z.infer<typeof ComputerStreamClientMessageSchema>;

export const ComputerStreamFrameMetaSchema = z.object({
  id: ComputerFrameIdSchema,
  capturedAt: z.string().datetime().max(64),
  mimeType: z.enum(["image/png", "image/jpeg"]),
  width: z.number().int().positive().max(16_384),
  height: z.number().int().positive().max(16_384),
});
export type ComputerStreamFrameMeta = z.infer<typeof ComputerStreamFrameMetaSchema>;

export const ComputerStreamServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    botId: z.string().min(1).max(128),
    width: z.number().int().positive().max(16_384),
    height: z.number().int().positive().max(16_384),
    interactive: z.boolean(),
    recordingSkillId: z.string().min(1).max(128).nullable(),
  }),
  z.object({
    type: z.literal("ack"),
    seq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    ok: z.boolean(),
    stale: z.boolean().optional(),
    error: z.string().max(512).optional(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string().max(512),
    code: z.enum(["unavailable", "forbidden", "conflict"]).optional(),
  }),
]);
export type ComputerStreamServerMessage = z.infer<typeof ComputerStreamServerMessageSchema>;

const frameTextEncoder = new TextEncoder();
const frameTextDecoder = new TextDecoder("utf-8", { fatal: true });

export function encodeComputerStreamFrame(
  meta: ComputerStreamFrameMeta,
  imageBytes: Uint8Array,
): Uint8Array {
  const metaBytes = frameTextEncoder.encode(JSON.stringify(meta));
  if (metaBytes.byteLength === 0 || metaBytes.byteLength > COMPUTER_STREAM_MAX_FRAME_META_BYTES) {
    throw new Error("Computer stream frame metadata exceeds bounds");
  }
  if (imageBytes.byteLength === 0 || imageBytes.byteLength > COMPUTER_FRAME_MAX_BYTES) {
    throw new Error("Computer stream frame image exceeds bounds");
  }
  const output = new Uint8Array(4 + metaBytes.byteLength + imageBytes.byteLength);
  new DataView(output.buffer, output.byteOffset, 4).setUint32(0, metaBytes.byteLength, false);
  output.set(metaBytes, 4);
  output.set(imageBytes, 4 + metaBytes.byteLength);
  return output;
}

export function decodeComputerStreamFrame(
  payload: Uint8Array,
): { meta: ComputerStreamFrameMeta; imageBytes: Uint8Array } | null {
  if (payload.byteLength < 6) return null;
  const metaLength = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, false);
  if (
    metaLength === 0 ||
    metaLength > COMPUTER_STREAM_MAX_FRAME_META_BYTES ||
    4 + metaLength >= payload.byteLength
  ) {
    return null;
  }
  try {
    const rawMeta = frameTextDecoder.decode(payload.subarray(4, 4 + metaLength));
    const parsed = ComputerStreamFrameMetaSchema.safeParse(JSON.parse(rawMeta));
    if (!parsed.success) return null;
    const imageBytes = payload.subarray(4 + metaLength);
    if (imageBytes.byteLength === 0 || imageBytes.byteLength > COMPUTER_FRAME_MAX_BYTES) {
      return null;
    }
    return { meta: parsed.data, imageBytes };
  } catch {
    return null;
  }
}
