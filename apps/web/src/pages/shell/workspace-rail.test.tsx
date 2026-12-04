// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((out, part, i) => `${out}${i > 0 ? values[i - 1] : ""}${part}`, ""),
  }),
}));

vi.mock("@orkbot/ui-web", () => ({
  Button: ({ children, type = "button", ...props }: ComponentProps<"button">) => (
    <button type={type} {...props}>
      {children}
    </button>
  ),
}));

vi.mock("../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));

import { WorkspaceRail } from "./workspace-rail";

describe("WorkspaceRail", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  it("opens context menu on right-click without preloading or switching workspace", async () => {
    const onPrepare = vi.fn();
    const onOpen = vi.fn();
    const onContextMenu = vi.fn();

    await act(async () => {
      root.render(
        <WorkspaceRail
          spaces={[
            { id: "sp-1", name: "Engineering", isDefault: true },
            { id: "sp-2", name: "Sales", isDefault: false },
          ]}
          activeId="sp-1"
          pendingId={null}
          onPrepare={onPrepare}
          onOpen={onOpen}
          onContextMenu={onContextMenu}
        />,
      );
    });

    const salesButton = container.querySelector<HTMLButtonElement>('button[aria-label="Sales"]')!;
    await act(async () => {
      salesButton.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 }));
      salesButton.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 40,
          clientY: 80,
        }),
      );
    });

    expect(onPrepare).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onContextMenu).toHaveBeenCalledTimes(1);
    expect(onContextMenu.mock.calls[0]?.[0]).toBe("sp-2");

    await act(async () => {
      salesButton.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      salesButton.click();
    });
    expect(onPrepare).toHaveBeenCalledWith("sp-2");
    expect(onOpen).toHaveBeenCalledWith("sp-2");
  });
});
