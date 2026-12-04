// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { randomUUID } from "node:crypto";

export interface ParsedMailAttachment {
  filename: string;
  contentType: string;
  size: number;
}

export interface ParsedEmailContent {
  subject: string;
  from: string;
  to: string;
  cc: string;
  replyTo: string;
  date: string;
  messageId: string;
  inReplyTo: string;
  references: string;
  text: string;
  html: string;
  textTruncated: boolean;
  attachments: ParsedMailAttachment[];
}

export interface OutgoingRawEmailInput {
  fromName?: string;
  fromEmail: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  references?: string;
}

function splitHeaderAndBody(raw: string): { head: string; body: string } {
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  if (crlf >= 0 && (lf < 0 || crlf < lf)) {
    return { head: raw.slice(0, crlf), body: raw.slice(crlf + 4) };
  }
  if (lf >= 0) {
    return { head: raw.slice(0, lf), body: raw.slice(lf + 2) };
  }
  return { head: raw, body: "" };
}

function parseHeaders(head: string): Map<string, string> {
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    const prev = headers.get(key);
    headers.set(key, prev ? `${prev}, ${value}` : value);
  }
  return headers;
}

function decodeCharsetBytes(bytes: Uint8Array, charset: string): string {
  const normalized = charset.trim().toLowerCase();
  try {
    return new TextDecoder(normalized || "utf-8", { fatal: false }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString("utf8");
  }
}

function decodeQuotedPrintableBytes(input: string, underscoreAsSpace = false): Uint8Array {
  const cleaned = input.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (underscoreAsSpace && ch === "_") {
      out.push(0x20);
      continue;
    }
    if (ch === "=" && i + 2 < cleaned.length) {
      const hex = cleaned.slice(i + 1, i + 3);
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const bytes = Buffer.from(ch, "utf8");
    for (const byte of bytes) out.push(byte);
  }
  return Uint8Array.from(out);
}

export function decodeEncodedWords(value: string): string {
  // Collapse whitespace separating adjacent RFC 2047 encoded words before decoding.
  const collapsed = value.replace(/(=\?[^?]+\?[bq]\?[^?]*\?=)[ \t\r\n]+(?==\?)/gi, "$1");
  return collapsed.replace(
    /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi,
    (_full, charset: string, encoding: string, payload: string) => {
      if (encoding.toUpperCase() === "B") {
        return decodeCharsetBytes(Buffer.from(payload, "base64"), charset);
      }
      return decodeCharsetBytes(decodeQuotedPrintableBytes(payload, true), charset);
    },
  );
}

function parseContentType(header: string | undefined): {
  mimeType: string;
  boundary?: string;
  charset: string;
  name?: string;
} {
  const raw = header?.trim() || "text/plain";
  const parts = raw.split(";");
  const mimeType = (parts[0] ?? "text/plain").trim().toLowerCase();
  let boundary: string | undefined;
  let charset = "utf-8";
  let name: string | undefined;
  for (const param of parts.slice(1)) {
    const eq = param.indexOf("=");
    if (eq <= 0) continue;
    const key = param.slice(0, eq).trim().toLowerCase();
    const val = param
      .slice(eq + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (key === "boundary" && val) boundary = val;
    else if (key === "charset" && val) charset = val;
    else if (key === "name" && val) name = decodeEncodedWords(val);
  }
  return { mimeType, boundary, charset, name };
}

function parseFilename(
  disposition: string | undefined,
  contentTypeName?: string,
): string | undefined {
  if (disposition) {
    const match = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(disposition);
    const raw = match?.[1] ?? match?.[2];
    if (raw) return decodeEncodedWords(raw.trim());
  }
  return contentTypeName;
}

function decodeBodyPart(
  body: string,
  cte: string | undefined,
  charset: string,
): {
  text: string;
  size: number;
} {
  const encoding = (cte ?? "").trim().toLowerCase();
  if (encoding === "base64") {
    const buf = Buffer.from(body.replace(/\s+/g, ""), "base64");
    return { text: decodeCharsetBytes(buf, charset), size: buf.byteLength };
  }
  if (encoding === "quoted-printable") {
    const bytes = decodeQuotedPrintableBytes(body, false);
    return { text: decodeCharsetBytes(bytes, charset), size: bytes.byteLength };
  }
  return { text: body, size: Buffer.byteLength(body, "utf8") };
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
};

const BLOCK_CLOSING_TAGS = new Set([
  "p",
  "div",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
]);

function isTagStartChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    ch === "!" ||
    ch === "/" ||
    ch === "<" ||
    ch === "?"
  );
}

function parseTagToken(rawTag: string): {
  tagName: string;
  isClosing: boolean;
  selfClosing: boolean;
} {
  let token = rawTag.trimStart();
  const isClosing = token.startsWith("/");
  if (isClosing) {
    token = token.slice(1).trimStart();
  }
  const selfClosing = !isClosing && rawTag.trimEnd().endsWith("/");
  let end = 0;
  while (end < token.length) {
    const ch = token[end]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "/") {
      break;
    }
    end += 1;
  }
  return {
    tagName: token.slice(0, end).toLowerCase(),
    isClosing,
    selfClosing,
  };
}

function stripTagsStateMachine(html: string): string {
  const out: string[] = [];
  let skipTag: "script" | "style" | null = null;
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (!skipTag) out.push(html.slice(i));
      break;
    }
    if (!skipTag && lt > i) {
      out.push(html.slice(i, lt));
    }

    if (skipTag) {
      const gt = html.indexOf(">", lt + 1);
      if (gt === -1) {
        break;
      }
      const nextLt = html.indexOf("<", lt + 1);
      if (nextLt !== -1 && nextLt < gt) {
        i = nextLt;
        continue;
      }
      const { tagName, isClosing } = parseTagToken(html.slice(lt + 1, gt));
      if (isClosing && tagName === skipTag) {
        skipTag = null;
        out.push(" ");
      }
      i = gt + 1;
      continue;
    }

    let j = lt + 1;
    let quote: '"' | "'" | null = null;
    let restarted = false;
    while (j < html.length) {
      const ch = html[j]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "<" && j + 1 < html.length && isTagStartChar(html[j + 1]!)) {
        i = j;
        restarted = true;
        break;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }

    if (restarted) {
      continue;
    }
    if (j >= html.length) {
      // Unclosed `<` at EOF: treat the remainder as ignored tag text.
      break;
    }

    const { tagName, isClosing, selfClosing } = parseTagToken(html.slice(lt + 1, j));
    if (!isClosing && !selfClosing && (tagName === "script" || tagName === "style")) {
      skipTag = tagName;
    } else if (!isClosing && (tagName === "br" || tagName === "hr")) {
      out.push("\n");
    } else if (isClosing && BLOCK_CLOSING_TAGS.has(tagName)) {
      out.push("\n");
    }
    i = j + 1;
  }

  return out.join("");
}

function decodeHtmlEntitiesSinglePass(text: string): string {
  return text.replace(/&(nbsp|amp|lt|gt|quot|#\d+|#x[0-9a-f]+);/gi, (match, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (entity.startsWith("#")) {
      const code = Number(entity.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_HTML_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

export function stripHtmlToText(html: string): string {
  return decodeHtmlEntitiesSinglePass(stripTagsStateMachine(html))
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseEmailSource(raw: Buffer | string, maxBodyChars = 32_000): ParsedEmailContent {
  const source = typeof raw === "string" ? raw : raw.toString("latin1");
  const { head } = splitHeaderAndBody(source);
  const topHeaders = parseHeaders(head);
  const textParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: ParsedMailAttachment[] = [];
  let visitedParts = 0;

  function walk(entityRaw: string, depth: number) {
    if (depth > 8 || visitedParts >= 64) return;
    visitedParts += 1;
    const { head: entityHead, body: entityBody } = splitHeaderAndBody(entityRaw);
    const headers = parseHeaders(entityHead);
    const ct = parseContentType(headers.get("content-type"));
    const disposition = headers.get("content-disposition");
    const cte = headers.get("content-transfer-encoding");

    if (ct.mimeType.startsWith("multipart/") && ct.boundary) {
      const marker = `--${ct.boundary}`;
      const segments = entityBody.split(marker).slice(1);
      for (const segment of segments) {
        if (segment.startsWith("--")) break;
        const normalized = segment.startsWith("\r\n")
          ? segment.slice(2)
          : segment.startsWith("\n")
            ? segment.slice(1)
            : segment;
        const trimmedEnd = normalized.replace(/\r?\n$/, "");
        if (trimmedEnd) walk(trimmedEnd, depth + 1);
      }
      return;
    }

    const decoded = decodeBodyPart(entityBody, cte, ct.charset);
    const filename = parseFilename(disposition, ct.name);
    const isAttachment =
      Boolean(disposition && /^attachment/i.test(disposition.trim())) ||
      (Boolean(filename) && ct.mimeType !== "text/plain" && ct.mimeType !== "text/html");

    if (isAttachment || (ct.mimeType !== "text/plain" && ct.mimeType !== "text/html")) {
      attachments.push({
        filename: filename ?? "attachment",
        contentType: ct.mimeType,
        size: decoded.size,
      });
      return;
    }

    if (ct.mimeType === "text/plain") textParts.push(decoded.text.trim());
    else if (ct.mimeType === "text/html") htmlParts.push(decoded.text.trim());
  }

  walk(source, 0);

  const html = htmlParts.filter(Boolean).join("\n\n");
  const rawText = textParts.filter(Boolean).join("\n\n") || (html ? stripHtmlToText(html) : "");
  const textTruncated = rawText.length > maxBodyChars;
  const text = textTruncated ? `${rawText.slice(0, maxBodyChars)}\n\n[Truncated]` : rawText;

  return {
    subject: decodeEncodedWords(topHeaders.get("subject") ?? ""),
    from: decodeEncodedWords(topHeaders.get("from") ?? ""),
    to: decodeEncodedWords(topHeaders.get("to") ?? ""),
    cc: decodeEncodedWords(topHeaders.get("cc") ?? ""),
    replyTo: decodeEncodedWords(topHeaders.get("reply-to") ?? ""),
    date: topHeaders.get("date") ?? "",
    messageId: topHeaders.get("message-id") ?? "",
    inReplyTo: topHeaders.get("in-reply-to") ?? "",
    references: topHeaders.get("references") ?? "",
    text,
    html: html.slice(0, maxBodyChars),
    textTruncated,
    attachments,
  };
}

function assertHeaderSafe(field: string, value: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`Invalid control characters in ${field} header`);
  }
  return value.trim();
}

function encodeHeaderWord(value: string): string {
  const safe = assertHeaderSafe("header", value);
  if (!safe) return "";
  // Encode non-ASCII header text as UTF-8 Base64 per RFC 2047.
  for (let i = 0; i < safe.length; i += 1) {
    if (safe.charCodeAt(i) > 0x7e) {
      return `=?UTF-8?B?${Buffer.from(safe, "utf8").toString("base64")}?=`;
    }
  }
  return safe;
}

function formatAddress(email: string, name?: string): string {
  const cleanEmail = assertHeaderSafe("email address", email);
  if (!name?.trim()) return cleanEmail;
  const cleanName = assertHeaderSafe("display name", name).replace(/"/g, "'");
  const encoded = encodeHeaderWord(cleanName);
  return encoded.startsWith("=?") ? `${encoded} <${cleanEmail}>` : `"${encoded}" <${cleanEmail}>`;
}

function foldBase64(value: string): string {
  const b64 = Buffer.from(value, "utf8").toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

export function buildRawEmailMessage(input: OutgoingRawEmailInput): Buffer {
  if (!input.to.length) throw new Error("At least one recipient email address is required");
  const headers: string[] = [
    `From: ${formatAddress(input.fromEmail, input.fromName)}`,
    `To: ${input.to.map((addr) => assertHeaderSafe("to", addr)).join(", ")}`,
  ];
  if (input.cc?.length) {
    headers.push(`Cc: ${input.cc.map((addr) => assertHeaderSafe("cc", addr)).join(", ")}`);
  }
  if (input.bcc?.length) {
    headers.push(`Bcc: ${input.bcc.map((addr) => assertHeaderSafe("bcc", addr)).join(", ")}`);
  }
  if (input.replyTo?.trim()) {
    headers.push(`Reply-To: ${assertHeaderSafe("reply-to", input.replyTo)}`);
  }
  headers.push(`Subject: ${encodeHeaderWord(input.subject)}`);
  headers.push(`Date: ${new Date().toUTCString()}`);
  headers.push(`Message-ID: <${randomUUID()}@ork.local>`);
  if (input.inReplyTo?.trim()) {
    headers.push(`In-Reply-To: ${assertHeaderSafe("in-reply-to", input.inReplyTo)}`);
  }
  if (input.references?.trim()) {
    headers.push(`References: ${assertHeaderSafe("references", input.references)}`);
  }
  headers.push("MIME-Version: 1.0");

  if (input.html?.trim()) {
    const boundary = `ork-alt-${randomUUID().replace(/-/g, "")}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const parts = [
      `--${boundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: base64",
      "",
      foldBase64(input.text),
      `--${boundary}`,
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: base64",
      "",
      foldBase64(input.html),
      `--${boundary}--`,
      "",
    ];
    return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`, "utf8");
  }

  headers.push('Content-Type: text/plain; charset="utf-8"');
  headers.push("Content-Transfer-Encoding: base64");
  return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${foldBase64(input.text)}\r\n`, "utf8");
}
