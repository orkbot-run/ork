// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// @vitest-environment jsdom

import type { ManagedOrganizationPerson, ManagedWorkspaceCreateOptions } from "@orkbot/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((out, part, i) => `${out}${i > 0 ? values[i - 1] : ""}${part}`, ""),
  }),
  Trans: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("@orkbot/ui-web", () => ({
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

import { NewSpaceDialog } from "./dialogs";

describe("NewSpaceDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  const flush = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };

  function findButton(label: string) {
    const button = [...container.querySelectorAll("button")].find(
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
  });

  it("creates immediately in non-managed single-step mode", async () => {
    const onCreate = vi.fn(
      async (_name: string, _options?: ManagedWorkspaceCreateOptions) => "space-1",
    );
    const onDone = vi.fn();
    await act(async () => {
      root.render(
        <NewSpaceDialog
          loadItems={async () => []}
          chooseItems={async () => undefined}
          onCancel={() => undefined}
          onCreate={onCreate}
          onDone={onDone}
        />,
      );
    });
    await flush();

    expect(container.querySelector("textarea")).toBeNull();
    await setInput(container.querySelector("input")!, "Support");
    await act(async () => {
      findButton("Create space").click();
    });
    await flush();

    expect(onCreate).toHaveBeenCalledWith("Support", undefined);
    expect(onDone).toHaveBeenCalledWith("space-1");
  });

  it("collects description and workspace access in managed mode", async () => {
    const onCreate = vi.fn(
      async (_name: string, _options?: ManagedWorkspaceCreateOptions) => "space-2",
    );
    const onDone = vi.fn();
    const loadPeople = vi.fn(
      async (): Promise<ManagedOrganizationPerson[]> => [
        { id: "u1", name: "Alice Admin", role: "admin" } as ManagedOrganizationPerson,
        { id: "u2", name: "Bob Member", role: "member" } as ManagedOrganizationPerson,
      ],
    );

    await act(async () => {
      root.render(
        <NewSpaceDialog
          managedWorkspace
          loadItems={async () => []}
          chooseItems={async () => undefined}
          loadPeople={loadPeople}
          onCancel={() => undefined}
          onCreate={onCreate}
          onDone={onDone}
        />,
      );
    });
    await flush();

    await setInput(container.querySelector("input")!, "Product");
    await setInput(container.querySelector("textarea")!, "Core team");
    await act(async () => {
      findButton("Continue").click();
    });
    await flush();

    expect(loadPeople).toHaveBeenCalledTimes(1);
    const accessContainer = container.querySelector('[data-testid="new-space-access"]')!;
    expect(container.textContent).toContain("Choose workspace access");
    expect(accessContainer.textContent).toContain("Admin · automatic");

    await setSelect(container.querySelector('select[aria-label="Person to add"]')!, "u2");
    await act(async () => {
      findButton("Add").click();
    });
    await setSelect(
      container.querySelector('select[aria-label="Workspace access for Bob Member"]')!,
      "admin",
    );
    await act(async () => {
      findButton("Create space").click();
    });
    await flush();

    expect(onCreate).toHaveBeenCalledWith("Product", {
      description: "Core team",
      members: [{ userId: "u2", role: "admin" }],
    });
    expect(onDone).toHaveBeenCalledWith("space-2");
  });
});
