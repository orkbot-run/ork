// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import type { Routine } from "@orkbot/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/core/macro", () => ({
  t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
}));

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@orkbot/ui-web", () => ({
  Button: ({
    size: _size,
    variant: _variant,
    ...props
  }: ComponentProps<"button"> & { size?: string; variant?: string }) => (
    <button type="button" {...props} />
  ),
  ContextMenuContent: ({ children, ...props }: ComponentProps<"div">) => (
    <div role="menu" {...props}>
      {children}
    </div>
  ),
  ContextMenuItem: ({
    children,
    variant: _variant,
    onClick,
  }: {
    children?: ReactNode;
    variant?: string;
    onClick?: () => void;
  }) => (
    <button type="button" role="menuitem" onClick={onClick}>
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
  ContextMenuSub: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ContextMenuSubContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ContextMenuSubTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuSub: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuSubContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuSubTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  NativeSelect: ({ children, ...props }: ComponentProps<"select">) => (
    <select {...props}>{children}</select>
  ),
  NativeSelectOption: ({ children, ...props }: ComponentProps<"option">) => (
    <option {...props}>{children}</option>
  ),
  Popover: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  PopoverContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Switch: (props: ComponentProps<"input">) => <input type="checkbox" {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
}));

vi.mock("../../lib/query", () => ({
  useSpaceQueries: () => ({}),
}));

vi.mock("../../lib/rpc", () => ({
  rpc: {},
}));

vi.mock("../RoutineRunHistory", () => ({
  RoutineRunHistory: () => null,
}));

import { BotContextMenu } from "../BotContextMenu";
import { RoutineList } from "../RoutineEditor";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const baseBot = {
  name: "Planner",
  pinned: false,
  sectionId: null,
  unread: false,
};

const sampleRoutine: Routine = {
  id: "routine-1",
  botId: "bot-1",
  name: "Morning standup",
  prompt: "Summarize updates",
  crons: ["0 9 * * *"],
  timezone: "UTC",
  notify: true,
  webhookEnabled: false,
  githubEnabled: false,
  messageProvider: null,
  modelProvider: null,
  modelId: null,
  thinkingLevel: null,
  watch: null,
  watchState: null,
  active: true,
  lastRunAt: null,
  nextRunAt: null,
  createdAt: new Date(0).toISOString(),
};

describe("shared workspace UI controls", () => {
  it("narrows BotContextMenu to read/snooze/details for non-admin workspace members", () => {
    const onEdit = vi.fn();
    const renderMenu = (canManageWorkspace: boolean) => {
      act(() =>
        root.render(
          <BotContextMenu
            bot={baseBot}
            onClose={vi.fn()}
            onTogglePinned={vi.fn()}
            sections={[]}
            onMoveToSection={vi.fn()}
            onCreateSection={vi.fn()}
            onToggleUnread={vi.fn()}
            onEdit={onEdit}
            onDuplicate={vi.fn()}
            onClear={vi.fn()}
            onArchive={vi.fn()}
            onDelete={vi.fn()}
            onSnooze={vi.fn()}
            canManageWorkspace={canManageWorkspace}
          />,
        ),
      );
    };

    renderMenu(false);
    const memberText = container.textContent ?? "";
    expect(memberText).toContain("Mark as Unread");
    expect(memberText).toContain("Snooze");
    expect(memberText).toContain("Details");
    expect(memberText).not.toContain("Pin");
    expect(memberText).not.toContain("Move to");
    expect(memberText).not.toContain("Edit Profile");
    expect(memberText).not.toContain("Duplicate");
    expect(memberText).not.toContain("Clear conversation");
    expect(memberText).not.toContain("Archive");
    expect(memberText).not.toContain("Delete");

    renderMenu(true);
    const adminText = container.textContent ?? "";
    expect(adminText).toContain("Pin");
    expect(adminText).toContain("Move to");
    expect(adminText).toContain("Edit Profile");
    expect(adminText).toContain("Duplicate");
    expect(adminText).toContain("Clear conversation");
    expect(adminText).toContain("Archive");
    expect(adminText).toContain("Delete");
  });

  it("hides routine creation for non-admin members while keeping routine inspection clickable", () => {
    const onCreate = vi.fn();
    const onEdit = vi.fn();

    const renderList = (canManageWorkspace: boolean) => {
      act(() =>
        root.render(
          <RoutineList
            routines={[sampleRoutine]}
            onCreate={onCreate}
            onEdit={onEdit}
            onStop={vi.fn()}
            canManageWorkspace={canManageWorkspace}
          />,
        ),
      );
    };

    renderList(false);
    expect(container.querySelector('[data-testid="routine-create-button"]')).toBeNull();
    const routineButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes("Morning standup"),
    );
    expect(routineButton).toBeTruthy();
    act(() => routineButton?.click());
    expect(onEdit).toHaveBeenCalledWith(sampleRoutine);

    renderList(true);
    const createButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="routine-create-button"]',
    );
    expect(createButton).not.toBeNull();
    act(() => createButton?.click());
    expect(onCreate).toHaveBeenCalledOnce();
  });
});
