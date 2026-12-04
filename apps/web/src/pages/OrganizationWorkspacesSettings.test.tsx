// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// @vitest-environment jsdom

import type {
  ManagedOrganizationPerson,
  ManagedOrganizationWorkspaces,
  ManagedWorkspaceMember,
  ManagedWorkspaceSummary,
} from "@orkbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { accountsMock, stableT } = vi.hoisted(() => ({
  accountsMock: { current: null as Record<string, unknown> | null },
  stableT: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((out, part, i) => `${out}${i > 0 ? values[i - 1] : ""}${part}`, ""),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: stableT }),
  Trans: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("../lib/desktop", () => ({
  desktopBridge: () => (accountsMock.current ? { accounts: accountsMock.current } : null),
}));

vi.mock("@orkbot/ui-web", () => ({
  AlertDialog: ({ children, open }: { children?: ReactNode; open?: boolean }) =>
    open ? <div data-testid="alert-dialog">{children}</div> : null,
  AlertDialogAction: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  AlertDialogCancel: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  AlertDialogContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  Button: ({ children, type = "button", ...props }: React.ComponentProps<"button">) => (
    <button type={type} {...props}>
      {children}
    </button>
  ),
  Dialog: ({ children, open }: { children?: ReactNode; open?: boolean }) =>
    open ? <div data-testid="dialog">{children}</div> : null,
  DialogContent: ({
    children,
    showCloseButton: _showCloseButton,
  }: {
    children?: ReactNode;
    className?: string;
    showCloseButton?: boolean;
  }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  Input: (props: React.ComponentProps<"input">) => <input {...props} />,
  NativeSelect: ({ children, ...props }: React.ComponentProps<"select">) => (
    <select {...props}>{children}</select>
  ),
  NativeSelectOption: ({ children, ...props }: React.ComponentProps<"option">) => (
    <option {...props}>{children}</option>
  ),
  Textarea: (props: React.ComponentProps<"textarea">) => <textarea {...props} />,
}));

import {
  ManagedWorkspaceSettingsModal,
  OrganizationWorkspacesSettings,
  resolveManagedWorkspaceForSpace,
} from "./OrganizationWorkspacesSettings";

function makeWorkspace(overrides: Partial<ManagedWorkspaceSummary> = {}): ManagedWorkspaceSummary {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Engineering",
    description: "Build core services",
    serverId: "server-1",
    serverName: "EU Prod",
    serverState: "ready",
    state: "ready",
    role: "admin",
    archivedAt: null,
    lifecycleKind: null,
    lifecycleStatus: null,
    lifecycleError: null,
    ...overrides,
  } as ManagedWorkspaceSummary;
}

describe("OrganizationWorkspacesSettings", () => {
  let container: HTMLDivElement;
  let root: Root;

  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  async function render(accountsUrl: string | null = "https://accounts.ork.bot/orgs/org-1") {
    await act(async () => {
      root.render(<OrganizationWorkspacesSettings accountsUrl={accountsUrl} />);
    });
    await flush();
  }

  function findButton(label: string, scope: ParentNode = container) {
    const button = [...scope.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === label,
    );
    if (!button) throw new Error(`Button not found: ${label}`);
    return button as HTMLButtonElement;
  }

  async function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  async function setSelect(element: HTMLSelectElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        element,
        value,
      );
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    accountsMock.current = null;
    vi.restoreAllMocks();
  });

  it("shows a fallback action when desktop workspace APIs are unavailable", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    accountsMock.current = {};
    await render("https://accounts.ork.bot/orgs/org-1");

    expect(container.textContent).toContain("Manage workspaces in the Ork desktop or mobile app");
    await act(async () => {
      findButton("Open Ork Accounts").click();
    });
    expect(openSpy).toHaveBeenCalledWith(
      "https://accounts.ork.bot/orgs/org-1",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("gates actions by organization and workspace role", async () => {
    const memberDirectory: ManagedOrganizationWorkspaces = {
      organizationId: "org-1",
      organizationName: "Acme Corp",
      organizationType: "shared",
      organizationRole: "member",
      workspaces: [
        makeWorkspace({ id: "ws-admin", name: "Admin Space", role: "admin" }),
        makeWorkspace({ id: "ws-member", name: "Member Space", role: "member" }),
        makeWorkspace({
          id: "ws-archived",
          name: "Old Space",
          role: "member",
          archivedAt: "2026-01-01T00:00:00Z",
          lifecycleKind: "archive",
          lifecycleStatus: "complete",
          state: "disabled",
        }),
      ],
    } as ManagedOrganizationWorkspaces;

    accountsMock.current = {
      organizationWorkspaces: vi.fn(async () => memberDirectory),
      workspaceMembers: vi.fn(async () => []),
      updateWorkspace: vi.fn(async () => {}),
    };

    await render();

    expect(container.textContent).not.toContain("Create workspace");
    expect(container.textContent).not.toContain("Archived workspaces");

    const adminCard = container.querySelector('article[aria-label="Admin Space"]')!;
    expect(adminCard.textContent).toContain("Manage access");
    expect(adminCard.textContent).toContain("Settings");

    const memberCard = container.querySelector('article[aria-label="Member Space"]')!;
    expect(memberCard.textContent).not.toContain("Manage access");
    expect(memberCard.textContent).not.toContain("Settings");

    // Workspace admin without org admin role cannot archive/delete inside Settings dialog.
    await act(async () => {
      findButton("Settings", adminCard).click();
    });
    const dialog = container.querySelector('[data-testid="dialog"]')!;
    expect(dialog.textContent).not.toContain("Archive workspace");
    expect(dialog.textContent).not.toContain("Delete workspace");
  });

  it("supports creating, updating access, editing, archiving, restoring, and deleting workspaces", async () => {
    const active = makeWorkspace({ id: "ws-1", name: "Product", description: "Launch hub" });
    const archived = makeWorkspace({
      id: "ws-2",
      name: "Legacy",
      state: "disabled",
      archivedAt: "2026-01-02T00:00:00Z",
      lifecycleKind: "archive",
      lifecycleStatus: "complete",
    });
    const directory: ManagedOrganizationWorkspaces = {
      organizationId: "org-1",
      organizationName: "Acme Corp",
      organizationType: "shared",
      organizationRole: "admin",
      workspaces: [active, archived],
    } as ManagedOrganizationWorkspaces;

    const people: ManagedOrganizationPerson[] = [
      { id: "u-admin", name: "Alice Admin", role: "admin" } as ManagedOrganizationPerson,
      { id: "u-member", name: "Bob Member", role: "member" } as ManagedOrganizationPerson,
    ];
    const members: ManagedWorkspaceMember[] = [
      {
        userId: "u-admin",
        name: "Alice Admin",
        organizationRole: "admin",
        role: "admin",
      } as ManagedWorkspaceMember,
      {
        userId: "u-member",
        name: "Bob Member",
        organizationRole: "member",
        role: null,
      } as ManagedWorkspaceMember,
    ];

    const createWorkspace = vi.fn(async () => "ws-3");
    const organizationPeople = vi.fn(async () => people);
    const workspaceMembers = vi.fn(async () => members);
    const setWorkspaceMember = vi.fn(async () => {});
    const updateWorkspace = vi.fn(async () => {});
    const archiveWorkspace = vi.fn(async () => {});
    const restoreWorkspace = vi.fn(async () => {});
    const deleteWorkspace = vi.fn(async () => {});

    accountsMock.current = {
      organizationWorkspaces: vi.fn(async () => directory),
      createWorkspace,
      organizationPeople,
      workspaceMembers,
      setWorkspaceMember,
      updateWorkspace,
      archiveWorkspace,
      restoreWorkspace,
      deleteWorkspace,
    };

    await render();

    // 1. Two-step create workspace
    await act(async () => {
      findButton("Create workspace").click();
    });
    const createDialog = container.querySelector('[data-testid="dialog"]')!;
    await setInput(
      createDialog.querySelector<HTMLInputElement>('input[placeholder="e.g. Product team"]')!,
      "Support",
    );
    await setInput(createDialog.querySelector("textarea")!, "Helpdesk");
    await act(async () => {
      findButton("Continue", createDialog).click();
    });
    await flush();

    expect(organizationPeople).toHaveBeenCalledTimes(1);
    expect(createDialog.textContent).toContain("Admin · automatic");
    await setSelect(createDialog.querySelector('select[aria-label="Person to add"]')!, "u-member");
    await act(async () => {
      findButton("Add", createDialog).click();
    });
    await act(async () => {
      findButton("Create workspace", createDialog).click();
    });
    await flush();

    expect(createWorkspace).toHaveBeenCalledWith("Support", expect.any(String), {
      description: "Helpdesk",
      members: [{ userId: "u-member", role: "member" }],
    });

    // 2. Manage access
    const activeCard = container.querySelector('article[aria-label="Product"]')!;
    await act(async () => {
      findButton("Manage access", activeCard).click();
    });
    await flush();
    const accessDialog = container.querySelector('[data-testid="dialog"]')!;
    await setSelect(accessDialog.querySelector('select[aria-label="Person to add"]')!, "u-member");
    await act(async () => {
      findButton("Add", accessDialog).click();
    });
    await flush();
    expect(setWorkspaceMember).toHaveBeenCalledWith("ws-1", "u-member", "member");

    const memberRoleSelect = accessDialog.querySelector<HTMLSelectElement>(
      'select[aria-label="Workspace access for Bob Member"]',
    )!;
    await setSelect(memberRoleSelect, "admin");
    await flush();
    expect(setWorkspaceMember).toHaveBeenCalledWith("ws-1", "u-member", "admin");

    await setSelect(memberRoleSelect, "none");
    await flush();
    expect(setWorkspaceMember).toHaveBeenCalledWith("ws-1", "u-member", null);

    // Close access dialog via overlay Backdrop/Escape isn't wired in mock, so verify other dialogs on archived/active:
    // Re-render cleanly for edit/archive/restore/delete sequence
    await act(async () => {
      root.unmount();
      root = createRoot(container);
    });
    await render();

    // 3. Settings edit
    const refreshedCard = container.querySelector('article[aria-label="Product"]')!;
    await act(async () => {
      findButton("Settings", refreshedCard).click();
    });
    const editDialog = container.querySelector('[data-testid="dialog"]')!;
    await setInput(editDialog.querySelector("input")!, "Product Ops");
    await setInput(editDialog.querySelector("textarea")!, "Updated scope");
    await act(async () => {
      findButton("Save", editDialog).click();
    });
    await flush();
    expect(updateWorkspace).toHaveBeenCalledWith("ws-1", {
      name: "Product Ops",
      description: "Updated scope",
    });

    // 4. Archive confirmation from Settings dialog
    await act(async () => {
      findButton("Settings", refreshedCard).click();
    });
    const editDialog2 = container.querySelector('[data-testid="dialog"]')!;
    await act(async () => {
      findButton("Archive workspace", editDialog2).click();
    });
    const archiveAlert = container.querySelector('[data-testid="alert-dialog"]')!;
    await act(async () => {
      findButton("Archive", archiveAlert).click();
    });
    await flush();
    expect(archiveWorkspace).toHaveBeenCalledWith("ws-1");

    // 5. Restore archived workspace
    const archivedCard = container.querySelector('article[aria-label="Legacy"]')!;
    await act(async () => {
      findButton("Restore", archivedCard).click();
    });
    await flush();
    expect(restoreWorkspace).toHaveBeenCalledWith("ws-2");

    // 6. Delete archived workspace with exact name confirmation
    await act(async () => {
      findButton("Delete", archivedCard).click();
    });
    const deleteDialog = container.querySelector('[data-testid="dialog"]')!;
    const deleteConfirmButton = findButton("Delete permanently", deleteDialog);
    expect(deleteConfirmButton.disabled).toBe(true);
    await setInput(deleteDialog.querySelector("input")!, "Wrong");
    expect(deleteConfirmButton.disabled).toBe(true);
    await setInput(deleteDialog.querySelector("input")!, "Legacy");
    expect(deleteConfirmButton.disabled).toBe(false);
    await act(async () => {
      deleteConfirmButton.click();
    });
    await flush();
    expect(deleteWorkspace).toHaveBeenCalledWith("ws-2", "Legacy");
  });
});

describe("ManagedWorkspaceSettingsModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  function findButton(label: string, scope: ParentNode = container) {
    const button = [...scope.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === label,
    );
    if (!button) throw new Error(`Button not found: ${label}`);
    return button as HTMLButtonElement;
  }

  async function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  async function setSelect(element: HTMLSelectElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(
        element,
        value,
      );
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    accountsMock.current = null;
    vi.restoreAllMocks();
  });

  it("resolves bound spaces by centralWorkspaceId and leaves private spaces unbound", () => {
    const ws1 = makeWorkspace({ id: "ws-1", name: "Engineering", serverId: "srv-1" });
    const ws2 = makeWorkspace({ id: "ws-2", name: "Engineering", serverId: "srv-2" });
    const directory = {
      organizationId: "org-1",
      organizationName: "Acme Corp",
      organizationType: "shared",
      organizationRole: "admin",
      currentServerId: "srv-1",
      currentWorkspaceId: "ws-1",
      workspaces: [ws1, ws2],
    } as ManagedOrganizationWorkspaces;

    expect(
      resolveManagedWorkspaceForSpace(directory, {
        id: "sp-2",
        name: "Engineering",
        centralWorkspaceId: "ws-2",
      }),
    ).toBe(ws2);
    expect(
      resolveManagedWorkspaceForSpace(directory, {
        id: "sp-child",
        name: "Private notes",
        centralWorkspaceId: null,
      }),
    ).toBeNull();
    expect(
      resolveManagedWorkspaceForSpace(
        directory,
        { id: "sp-active", name: "Local alias" },
        "sp-active",
      ),
    ).toBe(ws1);
  });

  it("falls back directly to space preferences when centralWorkspaceId is null", async () => {
    const onOpenSpacePreferences = vi.fn();
    const organizationWorkspaces = vi.fn();
    accountsMock.current = { organizationWorkspaces };

    await act(async () => {
      root.render(
        <ManagedWorkspaceSettingsModal
          space={{ id: "sp-child", name: "Private child", centralWorkspaceId: null }}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onRemoved={vi.fn()}
          onOpenSpacePreferences={onOpenSpacePreferences}
        />,
      );
    });
    await flush();

    expect(onOpenSpacePreferences).toHaveBeenCalledTimes(1);
    expect(organizationWorkspaces).not.toHaveBeenCalled();
  });

  it("supports editing details, managing people access, archiving, and deleting", async () => {
    const target = makeWorkspace({ id: "ws-1", name: "Product", description: "Launch hub" });
    const directory = {
      organizationId: "org-1",
      organizationName: "Acme Corp",
      organizationType: "shared",
      organizationRole: "admin",
      currentServerId: "server-1",
      currentWorkspaceId: "ws-1",
      workspaces: [target],
    } as ManagedOrganizationWorkspaces;
    const members: ManagedWorkspaceMember[] = [
      {
        userId: "u-admin",
        name: "Alice Admin",
        organizationRole: "admin",
        role: "admin",
      } as ManagedWorkspaceMember,
      {
        userId: "u-member",
        name: "Bob Member",
        organizationRole: "member",
        role: null,
      } as ManagedWorkspaceMember,
    ];

    const updateWorkspace = vi.fn(async () => {});
    const setWorkspaceMember = vi.fn(async () => {});
    const archiveWorkspace = vi.fn(async () => {});
    const deleteWorkspace = vi.fn(async () => {});
    const onChanged = vi.fn();
    const onRemoved = vi.fn();

    accountsMock.current = {
      organizationWorkspaces: vi.fn(async () => directory),
      workspaceMembers: vi.fn(async () => members),
      updateWorkspace,
      setWorkspaceMember,
      archiveWorkspace,
      deleteWorkspace,
    };

    await act(async () => {
      root.render(
        <ManagedWorkspaceSettingsModal
          space={{ id: "sp-1", name: "Product", centralWorkspaceId: "ws-1" }}
          currentSpaceId="sp-1"
          onClose={vi.fn()}
          onChanged={onChanged}
          onRemoved={onRemoved}
          onOpenSpacePreferences={vi.fn()}
        />,
      );
    });
    await flush();

    const dialog = container.querySelector('[data-testid="dialog"]')!;
    await setInput(dialog.querySelector("input")!, "Product Ops");
    await setInput(dialog.querySelector("textarea")!, "Updated scope");
    await act(async () => {
      findButton("Save", dialog).click();
    });
    await flush();
    expect(updateWorkspace).toHaveBeenCalledWith("ws-1", {
      name: "Product Ops",
      description: "Updated scope",
    });
    expect(onChanged).toHaveBeenCalled();

    // Add person, promote to admin, then remove access
    await setSelect(dialog.querySelector('select[aria-label="Person to add"]')!, "u-member");
    await act(async () => {
      findButton("Add", dialog).click();
    });
    await flush();
    expect(setWorkspaceMember).toHaveBeenCalledWith("ws-1", "u-member", "member");

    const roleSelect = dialog.querySelector<HTMLSelectElement>(
      'select[aria-label="Workspace access for Bob Member"]',
    )!;
    await setSelect(roleSelect, "admin");
    await flush();
    expect(setWorkspaceMember).toHaveBeenCalledWith("ws-1", "u-member", "admin");

    await setSelect(roleSelect, "none");
    await flush();
    expect(setWorkspaceMember).toHaveBeenCalledWith("ws-1", "u-member", null);

    // Archive flow
    await act(async () => {
      findButton("Archive workspace", dialog).click();
    });
    const alertDialog = container.querySelector('[data-testid="alert-dialog"]')!;
    await act(async () => {
      findButton("Archive", alertDialog).click();
    });
    await flush();
    expect(archiveWorkspace).toHaveBeenCalledWith("ws-1");
    expect(onRemoved).toHaveBeenCalledTimes(1);

    // Remount cleanly to exercise permanent delete flow
    await act(async () => {
      root.unmount();
      root = createRoot(container);
    });
    await act(async () => {
      root.render(
        <ManagedWorkspaceSettingsModal
          space={{ id: "sp-1", name: "Product", centralWorkspaceId: "ws-1" }}
          currentSpaceId="sp-1"
          onClose={vi.fn()}
          onChanged={onChanged}
          onRemoved={onRemoved}
          onOpenSpacePreferences={vi.fn()}
        />,
      );
    });
    await flush();

    const deleteTrigger = findButton(
      "Delete workspace",
      container.querySelector('[data-testid="dialog"]')!,
    );
    await act(async () => {
      deleteTrigger.click();
    });
    const deleteDialog = container.querySelector('[data-testid="dialog"]')!;
    const confirmDelete = findButton("Delete permanently", deleteDialog);
    expect(confirmDelete.disabled).toBe(true);
    await setInput(deleteDialog.querySelector("input")!, "Product");
    expect(confirmDelete.disabled).toBe(false);
    await act(async () => {
      confirmDelete.click();
    });
    await flush();
    expect(deleteWorkspace).toHaveBeenCalledWith("ws-1", "Product");
    expect(onRemoved).toHaveBeenCalledTimes(2);
  });

  it("hides admin-only actions for regular workspace members while keeping space preferences", async () => {
    const memberWorkspace = makeWorkspace({ id: "ws-m", name: "Sales", role: "member" });
    const directory = {
      organizationId: "org-1",
      organizationName: "Acme Corp",
      organizationType: "shared",
      organizationRole: "member",
      currentServerId: "server-1",
      currentWorkspaceId: "ws-m",
      workspaces: [memberWorkspace],
    } as ManagedOrganizationWorkspaces;
    const onOpenSpacePreferences = vi.fn();

    accountsMock.current = {
      organizationWorkspaces: vi.fn(async () => directory),
      workspaceMembers: vi.fn(async () => []),
      updateWorkspace: vi.fn(async () => {}),
      setWorkspaceMember: vi.fn(async () => {}),
      archiveWorkspace: vi.fn(async () => {}),
      deleteWorkspace: vi.fn(async () => {}),
    };

    await act(async () => {
      root.render(
        <ManagedWorkspaceSettingsModal
          space={{ id: "sp-m", name: "Sales", centralWorkspaceId: "ws-m" }}
          onClose={vi.fn()}
          onChanged={vi.fn()}
          onRemoved={vi.fn()}
          onOpenSpacePreferences={onOpenSpacePreferences}
        />,
      );
    });
    await flush();

    const dialog = container.querySelector('[data-testid="dialog"]')!;
    expect(dialog.textContent).toContain(
      "Workspace admins can edit workspace settings and access.",
    );
    expect(dialog.textContent).not.toContain("Add a person");
    expect(dialog.textContent).not.toContain("Archive workspace");
    expect(dialog.textContent).not.toContain("Delete workspace");

    await act(async () => {
      findButton("Space preferences", dialog).click();
    });
    expect(onOpenSpacePreferences).toHaveBeenCalledTimes(1);
  });
});
