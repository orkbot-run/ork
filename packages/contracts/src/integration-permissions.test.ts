// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { describe, expect, it } from "vitest";
import {
  formatIntegrationPermissionDeniedMessage,
  formatIntegrationPermissionMode,
  isIntegrationToolAllowed,
  isIntegrationToolReadOnly,
  MAIL_ACCOUNT_TOOLS,
  normalizeIntegrationAllowedTools,
  normalizeIntegrationPermissionMode,
} from "./integration-permissions.js";

describe("integration permissions contract helpers", () => {
  it("normalizes permission modes and allowed tool lists safely", () => {
    expect(normalizeIntegrationPermissionMode("read_only")).toBe("read_only");
    expect(normalizeIntegrationPermissionMode("write_only")).toBe("write_only");
    expect(normalizeIntegrationPermissionMode("custom")).toBe("custom");
    expect(normalizeIntegrationPermissionMode("everything")).toBe("everything");
    expect(normalizeIntegrationPermissionMode("unknown")).toBe("everything");
    expect(normalizeIntegrationPermissionMode(null)).toBe("everything");

    expect(
      normalizeIntegrationAllowedTools([
        "  read_item  ",
        "read_item",
        "",
        42,
        "x".repeat(201),
        "write_item",
      ]),
    ).toEqual(["read_item", "write_item"]);

    const oversized = Array.from({ length: 600 }, (_, i) => `tool_${i}`);
    expect(normalizeIntegrationAllowedTools(oversized)).toHaveLength(500);
  });

  it("classifies read-only vs mutating tools fail-closed", () => {
    expect(isIntegrationToolReadOnly("delete_item", true)).toBe(true);
    expect(isIntegrationToolReadOnly("list_items", false)).toBe(false);
    expect(isIntegrationToolReadOnly("gmail_list_messages")).toBe(true);
    expect(isIntegrationToolReadOnly("search-issues")).toBe(true);
    expect(isIntegrationToolReadOnly("gmail_send_message")).toBe(false);
    expect(isIntegrationToolReadOnly("get_and_update_record")).toBe(false);
    expect(isIntegrationToolReadOnly("mystery_action")).toBe(false);
    expect(isIntegrationToolReadOnly("get_or_create_user")).toBe(false);
    expect(isIntegrationToolReadOnly("list_then_delete")).toBe(false);
  });

  it("evaluates all four permission modes strictly", () => {
    const readTool = { name: "mail_search_emails", readOnly: true };
    const writeTool = { name: "mail_send_email", readOnly: false };
    const unknownTool = { name: "mail_custom_op" };

    expect(
      isIntegrationToolAllowed(readTool, { permissionMode: "everything", allowedTools: [] }),
    ).toBe(true);
    expect(
      isIntegrationToolAllowed(writeTool, { permissionMode: "everything", allowedTools: [] }),
    ).toBe(true);
    expect(
      isIntegrationToolAllowed(unknownTool, { permissionMode: "everything", allowedTools: [] }),
    ).toBe(true);

    expect(
      isIntegrationToolAllowed(readTool, { permissionMode: "read_only", allowedTools: [] }),
    ).toBe(true);
    expect(
      isIntegrationToolAllowed(writeTool, { permissionMode: "read_only", allowedTools: [] }),
    ).toBe(false);
    expect(
      isIntegrationToolAllowed(unknownTool, { permissionMode: "read_only", allowedTools: [] }),
    ).toBe(false);

    expect(
      isIntegrationToolAllowed(readTool, { permissionMode: "write_only", allowedTools: [] }),
    ).toBe(false);
    expect(
      isIntegrationToolAllowed(writeTool, { permissionMode: "write_only", allowedTools: [] }),
    ).toBe(true);
    expect(
      isIntegrationToolAllowed(unknownTool, { permissionMode: "write_only", allowedTools: [] }),
    ).toBe(true);

    expect(
      isIntegrationToolAllowed(readTool, {
        permissionMode: "custom",
        allowedTools: ["mail_search_emails"],
      }),
    ).toBe(true);
    expect(
      isIntegrationToolAllowed(writeTool, {
        permissionMode: "custom",
        allowedTools: ["mail_search_emails"],
      }),
    ).toBe(false);
    expect(isIntegrationToolAllowed(readTool, { permissionMode: "custom", allowedTools: [] })).toBe(
      false,
    );
  });

  it("defines 8 per-account mail tools and formats clear denial messages", () => {
    expect(MAIL_ACCOUNT_TOOLS).toHaveLength(8);
    expect(MAIL_ACCOUNT_TOOLS.filter((tool) => tool.readOnly).map((t) => t.name)).toEqual([
      "mail_list_folders",
      "mail_search_emails",
      "mail_get_email",
    ]);
    expect(formatIntegrationPermissionMode("read_only")).toBe("Read-only");
    expect(formatIntegrationPermissionMode("write_only")).toBe("Write-only");
    expect(formatIntegrationPermissionMode("custom")).toBe("Custom");
    expect(formatIntegrationPermissionMode("everything")).toBe("Everything");

    const message = formatIntegrationPermissionDeniedMessage({
      integrationName: "Gmail",
      accountLabel: "alice@company.test",
      toolName: "gmail_send_message",
      mode: "read_only",
    });
    expect(message).toContain(
      'Action denied by integration permissions: "gmail_send_message" on Gmail (alice@company.test)',
    );
    expect(message).toContain('"Read-only"');
    expect(message).toContain("regardless of role");
    expect(message).toContain("Do not attempt workarounds");
  });
});
