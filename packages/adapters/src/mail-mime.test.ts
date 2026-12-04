// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { describe, expect, it } from "vitest";
import {
  buildRawEmailMessage,
  decodeEncodedWords,
  parseEmailSource,
  stripHtmlToText,
} from "./mail-mime.js";

describe("mail-mime", () => {
  it("decodes multipart messages, quoted-printable, RFC 2047 headers, and attachment metadata", () => {
    const raw = [
      "From: =?UTF-8?Q?Rafa=C5=82_Kowalski?= <rafal@example.test>",
      "To: team@example.test",
      "Subject: =?UTF-8?B?UmFwb3J0IHogdHl0dcWCdQ==?= =?UTF-8?Q?_#12?=",
      "Date: Thu, 04 Dec 2026 12:00:00 +0000",
      "Message-ID: <msg-1@example.test>",
      'Content-Type: multipart/mixed; boundary="mix-1"',
      "",
      "--mix-1",
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Cze=C5=9B=C4=87,=0Ato jest d=C5=82uga wiadomo=",
      "=C5=9B=C4=87.",
      "--mix-1",
      'Content-Type: application/pdf; name="invoice.pdf"',
      "Content-Transfer-Encoding: base64",
      'Content-Disposition: attachment; filename="invoice.pdf"',
      "",
      Buffer.from("%PDF-1.4 sample").toString("base64"),
      "--mix-1--",
      "",
    ].join("\r\n");

    const parsed = parseEmailSource(raw);
    expect(parsed.from).toBe("Rafał Kowalski <rafal@example.test>");
    expect(parsed.subject).toBe("Raport z tytułu #12");
    expect(parsed.text).toContain("Cześć,");
    expect(parsed.text).toContain("to jest długa wiadomość.");
    expect(parsed.attachments).toEqual([
      {
        filename: "invoice.pdf",
        contentType: "application/pdf",
        size: Buffer.byteLength("%PDF-1.4 sample"),
      },
    ]);
  });

  it("falls back to clean text from HTML-only emails and truncates long bodies", () => {
    const raw = [
      "From: noreply@example.test",
      "To: user@example.test",
      "Subject: Digest",
      'Content-Type: text/html; charset="utf-8"',
      "",
      "<div>Hello &amp; welcome!<br/><p>Second paragraph</p></div>",
    ].join("\r\n");

    const parsed = parseEmailSource(raw, 20);
    expect(parsed.textTruncated).toBe(true);
    expect(parsed.text).toContain("Hello & welcome!");
    expect(parsed.text).toContain("[Truncated]");
  });

  it("builds round-trippable RFC 2822 messages and rejects header injection", () => {
    const raw = buildRawEmailMessage({
      fromName: "Ork Bot",
      fromEmail: "bot@example.test",
      to: ["client@example.test"],
      cc: ["manager@example.test"],
      subject: "Zażółć gęślą jaźń",
      text: "Hello from Ork",
      html: "<p>Hello from Ork</p>",
    });

    const parsed = parseEmailSource(raw);
    expect(parsed.from).toContain("bot@example.test");
    expect(parsed.to).toBe("client@example.test");
    expect(parsed.cc).toBe("manager@example.test");
    expect(parsed.subject).toBe("Zażółć gęślą jaźń");
    expect(parsed.text).toBe("Hello from Ork");
    expect(parsed.html).toBe("<p>Hello from Ork</p>");

    expect(decodeEncodedWords("=?UTF-8?Q?Hello_World?=")).toBe("Hello World");
    expect(() =>
      buildRawEmailMessage({
        fromEmail: "bot@example.test",
        to: ["client@example.test"],
        subject: "Bad\r\nBcc: attacker@evil.test",
        text: "body",
      }),
    ).toThrow(/Invalid control characters/);
  });

  it("strips script/style tags (including spaced end tags and nested tricks) cleanly", () => {
    expect(stripHtmlToText("<p>Hi</p><script>alert(1)</script ><p>There</p>")).toBe("Hi\nThere");
    expect(stripHtmlToText('<style type="text/css">body{color:red}</style\t\n><b>Ok</b>')).toBe(
      "Ok",
    );
    expect(stripHtmlToText("Hello<script>if (a < 1) { alert(1); }</script >World")).toBe(
      "Hello World",
    );
    const nested = stripHtmlToText("Safe<scr<script>ipt>bad</script>Text");
    expect(nested).not.toContain("<script");
    expect(nested).not.toContain("bad");
    expect(nested).toBe("Safe Text");
  });

  it("decodes HTML entities in a single pass without double-unescaping", () => {
    expect(stripHtmlToText("<div>&amp;lt;script&amp;gt; &#39;quoted&#39; &#x26;</div>")).toBe(
      "&lt;script&gt; 'quoted' &",
    );
  });
});
