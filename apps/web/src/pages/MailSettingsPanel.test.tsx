// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MailSettingsPanel } from "./MailSettingsPanel";

const mailApi = vi.hoisted(() => ({
  accounts: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    test: vi.fn(),
    agents: vi.fn(),
    permissions: vi.fn(),
  },
  mcp: {
    info: vi.fn(),
    createToken: vi.fn(),
    revokeToken: vi.fn(),
  },
}));
const botsApi = vi.hoisted(() => ({
  list: vi.fn(async () => [
    { id: "bot-1", name: "Alpha", color: "#000000", archivedAt: null },
    { id: "bot-2", name: "Beta", color: "#111111", archivedAt: null },
  ]),
}));
const spaceRpcMock = vi.hoisted(() => ({
  mail: mailApi,
  bots: botsApi,
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((out, part, i) => `${out}${i ? values[i - 1] : ""}${part}`, ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("../lib/space-rpc", () => ({
  useBoundSpaceId: () => null,
  useSpaceRpc: () => spaceRpcMock,
}));

vi.mock("../lib/rpc", () => ({
  captureRpcContext: () => ({ client: spaceRpcMock, isCurrent: () => true }),
}));

vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    bots: {
      list: {
        queryOptions: () => ({ queryKey: ["bots", "list"] }),
      },
    },
    mail: {
      accounts: {
        list: {
          queryOptions: (opts?: { input?: { scope?: string } }) => ({
            queryKey: ["mail", "accounts", "list", opts?.input?.scope ?? "personal"],
          }),
          queryKey: (opts?: { input?: { scope?: string } }) => [
            "mail",
            "accounts",
            "list",
            opts?.input?.scope ?? "personal",
          ],
        },
      },
      mcp: {
        info: {
          queryOptions: (opts?: { input?: { scope?: string } }) => ({
            queryKey: ["mail", "mcp", "info", opts?.input?.scope ?? "personal"],
          }),
          queryKey: (opts?: { input?: { scope?: string } }) => [
            "mail",
            "mcp",
            "info",
            opts?.input?.scope ?? "personal",
          ],
        },
      },
    },
  }),
}));

vi.mock("@orkbot/ui-web", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
    AlertDialogAction: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
    AlertDialogCancel: ({ children }: { children?: ReactNode }) => (
      <button type="button">{children}</button>
    ),
    AlertDialogContent: Container,
    AlertDialogDescription: Container,
    AlertDialogFooter: Container,
    AlertDialogHeader: Container,
    AlertDialogTitle: Container,
    Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Button: ({ children, ...props }: React.ComponentProps<"button">) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
    DialogContent: Container,
    DialogClose: ({ children, render }: { children?: ReactNode; render?: React.ReactElement }) =>
      render ? <>{render}</> : <button type="button">{children}</button>,
    DialogDescription: Container,
    DialogFooter: Container,
    DialogHeader: Container,
    DialogTitle: Container,
    Input: (props: React.ComponentProps<"input">) => <input {...props} />,
    Label: ({ children, htmlFor, ...props }: React.ComponentProps<"label">) => (
      <label htmlFor={htmlFor} {...props}>
        {children}
      </label>
    ),
    NativeSelect: ({ children, ...props }: React.ComponentProps<"select">) => (
      <select {...props}>{children}</select>
    ),
    NativeSelectOption: ({ children, ...props }: React.ComponentProps<"option">) => (
      <option {...props}>{children}</option>
    ),
    BotAvatar: () => null,
    DropdownMenu: Container,
    DropdownMenuContent: Container,
    DropdownMenuSeparator: () => null,
    DropdownMenuTrigger: ({
      children,
      render,
    }: {
      children?: ReactNode;
      render?: React.ReactElement;
    }) => (render ? <>{render}</> : <button type="button">{children}</button>),
    DropdownMenuCheckboxItem: ({
      children,
      checked,
      onCheckedChange,
    }: {
      children?: ReactNode;
      checked?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={checked}
        onClick={() => onCheckedChange?.(!checked)}
      >
        {children}
      </button>
    ),
    Switch: ({
      checked,
      onCheckedChange,
      ...props
    }: {
      checked: boolean;
      onCheckedChange?: (value: boolean) => void;
    } & React.ComponentProps<"button">) => (
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onCheckedChange?.(!checked)}
        {...props}
      />
    ),
  };
});

async function renderPanel(props?: { scope?: "personal" | "organization"; readOnly?: boolean }) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <MailSettingsPanel {...props} />
      </QueryClientProvider>,
    );
  });
  return {
    container,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function findButton(container: HTMLElement, text: string) {
  const match = [...container.querySelectorAll("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
  if (!match) throw new Error(`Missing button: ${text}`);
  return match;
}

describe("MailSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mailApi.accounts.list.mockResolvedValue([
      {
        id: "acc-1",
        spaceId: "space-1",
        label: "Work",
        email: "work@example.com",
        displayName: "Work",
        imapHost: "imap.example.com",
        imapPort: 993,
        imapSecure: true,
        imapUsername: "work@example.com",
        sendMode: "smtp",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "work@example.com",
        relayUrl: null,
        hasImapPassword: true,
        hasSmtpPassword: true,
        hasRelayApiKey: false,
        enabled: true,
        isDefault: true,
        lastCheckedAt: null,
        lastStatus: "unknown",
        lastError: null,
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      },
    ]);
    mailApi.mcp.info.mockResolvedValue({
      endpointPath: "/api/mcp/mail",
      tokens: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders accounts, tests connections, creates accounts, and manages MCP Bearer tokens", async () => {
    mailApi.accounts.test.mockResolvedValue({
      ok: false,
      imap: { ok: true, folders: 4 },
      send: {
        ok: false,
        mode: "smtp",
        error: "connect ETIMEDOUT smtp.example.com:465",
        hint: "Switch outgoing mode to HTTPS Relay or IMAP Drafts.",
      },
    });
    mailApi.accounts.create.mockResolvedValue({ id: "acc-2" });
    mailApi.mcp.createToken.mockResolvedValue({
      token: {
        id: "tok-1",
        label: "Claude Desktop",
        tokenPrefix: "ork_mail_abcd12",
        lastUsedAt: null,
        createdAt: "2026-12-04T00:00:00.000Z",
      },
      bearerToken: "ork_mail_abcd1234567890",
    });
    mailApi.mcp.revokeToken.mockResolvedValue({ ok: true });

    const { container, cleanup } = await renderPanel();
    try {
      await vi.waitFor(() => expect(container.textContent).toContain("work@example.com"));

      await act(async () => findButton(container, "Test").click());
      await vi.waitFor(() => {
        expect(container.textContent).toContain("IMAP connected (4 folders).");
        expect(container.textContent).toContain("Switch outgoing mode to HTTPS Relay");
      });

      await act(async () => findButton(container, "Add account").click());
      const labelInput = container.querySelector<HTMLInputElement>("#mail-label")!;
      const emailInput = container.querySelector<HTMLInputElement>("#mail-email")!;
      const imapHostInput = container.querySelector<HTMLInputElement>("#mail-imap-host")!;
      const imapPassInput = container.querySelector<HTMLInputElement>("#mail-imap-pass")!;
      const sendModeSelect = container.querySelector<HTMLSelectElement>("#mail-send-mode")!;

      await act(async () => {
        const setVal = (el: HTMLInputElement | HTMLSelectElement, val: string) => {
          const proto =
            el instanceof HTMLSelectElement
              ? HTMLSelectElement.prototype
              : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, val);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        };
        setVal(labelInput, "Personal Drafts");
        setVal(emailInput, "me@example.com");
        setVal(imapHostInput, "imap.fastmail.com");
        setVal(imapPassInput, "app-password-123");
        setVal(sendModeSelect, "imap_draft");
      });

      await act(async () => findButton(container, "Save account").click());
      expect(mailApi.accounts.create).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "personal",
          label: "Personal Drafts",
          email: "me@example.com",
          imapHost: "imap.fastmail.com",
          sendMode: "imap_draft",
        }),
      );

      mailApi.mcp.info.mockResolvedValue({
        endpointPath: "/api/mcp/mail",
        tokens: [
          {
            id: "tok-1",
            label: "Claude Desktop",
            tokenPrefix: "ork_mail_abcd12",
            lastUsedAt: null,
            createdAt: "2026-12-04T00:00:00.000Z",
          },
        ],
      });
      await act(async () => findButton(container, "Create token").click());
      await vi.waitFor(() => {
        expect(container.textContent).toContain("ork_mail_abcd1234567890");
        expect(container.textContent).toContain("Claude Desktop");
      });

      await act(async () => findButton(container, "Revoke").click());
      expect(mailApi.mcp.revokeToken).toHaveBeenCalledWith({ id: "tok-1" });
    } finally {
      await cleanup();
    }
  });

  it("scopes RPC calls when scope='organization' and hides mutating actions when readOnly=true", async () => {
    mailApi.accounts.create.mockResolvedValue({ id: "acc-org-2" });
    mailApi.mcp.createToken.mockResolvedValue({
      token: {
        id: "tok-org-1",
        scope: "organization",
        label: "Org CI",
        tokenPrefix: "ork_mail_org12",
        lastUsedAt: null,
        createdAt: "2026-12-04T00:00:00.000Z",
      },
      bearerToken: "ork_mail_org1234567890",
    });

    const { container, cleanup } = await renderPanel({ scope: "organization" });
    try {
      await vi.waitFor(() => expect(container.textContent).toContain("work@example.com"));
      expect(mailApi.accounts.list).toHaveBeenCalledWith({ scope: "organization" });
      expect(mailApi.mcp.info).toHaveBeenCalledWith({ scope: "organization" });

      await act(async () => findButton(container, "Create token").click());
      expect(mailApi.mcp.createToken).toHaveBeenCalledWith({
        scope: "organization",
        label: "External MCP client",
      });
    } finally {
      await cleanup();
    }

    vi.clearAllMocks();
    mailApi.accounts.list.mockResolvedValue([
      {
        id: "acc-org-1",
        spaceId: "space-1",
        scope: "organization",
        label: "Support",
        email: "support@example.com",
        displayName: "Support",
        imapHost: "imap.example.com",
        imapPort: 993,
        imapSecure: true,
        imapUsername: "support@example.com",
        sendMode: "smtp",
        smtpHost: "smtp.example.com",
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: "support@example.com",
        relayUrl: null,
        hasImapPassword: true,
        hasSmtpPassword: true,
        hasRelayApiKey: false,
        enabled: true,
        isDefault: false,
        lastCheckedAt: null,
        lastStatus: "ok",
        lastError: null,
        createdAt: "2026-12-04T00:00:00.000Z",
        updatedAt: "2026-12-04T00:00:00.000Z",
      },
    ]);
    mailApi.mcp.info.mockResolvedValue({
      endpointPath: "/api/mcp/mail",
      tokens: [
        {
          id: "tok-org-1",
          scope: "organization",
          label: "Org Client",
          tokenPrefix: "ork_mail_org12",
          lastUsedAt: null,
          createdAt: "2026-12-04T00:00:00.000Z",
        },
      ],
    });

    const readOnlyView = await renderPanel({ scope: "organization", readOnly: true });
    try {
      await vi.waitFor(() =>
        expect(readOnlyView.container.textContent).toContain("support@example.com"),
      );
      expect(
        readOnlyView.container.querySelector('[data-testid="mail-readonly-notice"]'),
      ).not.toBeNull();
      const buttons = [...readOnlyView.container.querySelectorAll("button")].map(
        (btn) => btn.textContent,
      );
      expect(buttons.some((text) => text?.includes("Add account"))).toBe(false);
      expect(buttons.some((text) => text?.includes("Test"))).toBe(false);
      expect(buttons.some((text) => text?.includes("Edit"))).toBe(false);
      expect(buttons.some((text) => text?.includes("Create token"))).toBe(false);
      expect(buttons.some((text) => text?.includes("Revoke"))).toBe(false);
      expect(readOnlyView.container.textContent).toContain("/api/mcp/mail");
    } finally {
      await readOnlyView.cleanup();
    }
  });

  it("updates per-account bot access via mail.accounts.agents", async () => {
    const account = {
      id: "acc-1",
      spaceId: "space-1",
      scope: "personal",
      label: "Work",
      email: "work@example.com",
      displayName: "Work",
      imapHost: "imap.example.com",
      imapPort: 993,
      imapSecure: true,
      imapUsername: "work@example.com",
      sendMode: "smtp",
      smtpHost: "smtp.example.com",
      smtpPort: 465,
      smtpSecure: true,
      smtpUsername: "work@example.com",
      relayUrl: null,
      hasImapPassword: true,
      hasSmtpPassword: true,
      hasRelayApiKey: false,
      enabled: true,
      isDefault: true,
      allBots: true,
      botIds: [] as string[],
      lastCheckedAt: null,
      lastStatus: "ok",
      lastError: null,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    };
    mailApi.accounts.list.mockResolvedValue([account]);
    mailApi.accounts.agents.mockImplementation(
      async ({ allBots, botIds }: { allBots: boolean; botIds: string[] }) => {
        account.allBots = allBots;
        account.botIds = botIds;
        return account;
      },
    );
    mailApi.mcp.info.mockResolvedValue({ endpointPath: "/api/mcp/mail", tokens: [] });

    const view = await renderPanel();
    try {
      await vi.waitFor(() => expect(view.container.textContent).toContain("work@example.com"));
      const access = view.container.querySelector('[data-testid="agent-access"]');
      expect(access).not.toBeNull();
      const alphaOption = [...(access?.querySelectorAll('[role="menuitemcheckbox"]') ?? [])].find(
        (el) => el.textContent?.includes("Alpha"),
      ) as HTMLButtonElement | undefined;
      expect(alphaOption).toBeDefined();
      await act(async () => alphaOption!.click());
      expect(mailApi.accounts.agents).toHaveBeenCalledWith({
        id: "acc-1",
        allBots: false,
        botIds: ["bot-2"],
      });
    } finally {
      await view.cleanup();
    }
  });
});
