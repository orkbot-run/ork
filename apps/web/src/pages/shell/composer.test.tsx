// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// SPDX-FileCopyrightText: 2026 Ork contributors (modifications)
// Inherited Apache-2.0 material is preserved; source-owned composer recovery is an Ork addition.

// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { AgentSkillCatalogEntry, ThreadMessage } from "@orkbot/contracts";
import type { ComposerMention } from "@orkbot/core";
import { MODEL_REQUIRED_SEND_ERROR, resolveComposerSendPlan } from "@orkbot/core";
import type { ComponentProps, ReactNode } from "react";
import { act, createRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});

import { Dictation } from "../../lib/dictation";
import { createPageSession, PagesProvider } from "../../lib/pages";
import { Composer } from "./composer";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let composerProps: ComponentProps<typeof Composer>;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  localStorage.clear();
});

const bob: ComposerMention = { kind: "bot", id: "bot-2", name: "Bob" };
const summarize: AgentSkillCatalogEntry = {
  id: "skill-1",
  name: "summarize",
  description: "Summarize a document",
  source: "user",
  readOnly: false,
};

function renderComposer(
  onSend: ComponentProps<typeof Composer>["onSend"],
  overrides: Partial<ComponentProps<typeof Composer>> = {},
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // Reduced motion skips the chip-row resize animation, which jsdom cannot run.
  window.matchMedia ??= () =>
    ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  composerProps = {
    artifactTarget: { botId: "bot-1" },
    activeName: "Ada",
    running: false,
    pendingAttachments: [],
    attachmentNotice: null,
    sendError: null,
    onOpenModels: () => {},
    onOpenConnections: () => {},
    runError: null,
    runErrorId: null,
    onRunErrorPresented: () => {},
    onDismissError: () => {},
    sending: false,
    fileInputRef: createRef(),
    onAttachmentPick: () => true,
    onRemoveAttachment: () => {},
    onSend,
    onStop: async () => {},
    draftKey: "bot:bot-1",
    enterToSend: true,
    mentionTargets: [bob],
    agentSkills: [summarize],
    ...overrides,
  };
  rerenderComposer({});
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("composer textarea not found");
  return textarea;
}

function rerenderComposer(overrides: Partial<ComponentProps<typeof Composer>>) {
  composerProps = { ...composerProps, ...overrides };
  act(() => root?.render(<Composer {...composerProps} />));
}

it("shows a readable run error with raw details, while preserving send errors", () => {
  const runError = '429: {"message":"Too many requests","metadata":{"provider":"OpenRouter"}}';
  renderComposer(async () => true, { runError, runErrorId: "failed-run" });
  const error = container?.querySelector('[data-testid="composer-error"]');
  expect(error?.textContent).toContain(
    "Your OpenRouter is rate limiting requests. Try again shortly.",
  );
  const details = error?.querySelector("details");
  expect(details?.open).toBe(false);
  expect(details?.querySelector("summary")?.textContent).toBe("Details");
  act(() => details?.querySelector("summary")?.click());
  expect(details?.open).toBe(true);
  expect(details?.querySelector("pre")?.textContent).toBe(runError);

  rerenderComposer({ sendError: "Could not send the message." });
  expect(error?.textContent).toBe("Could not send the message.");
  expect(error?.querySelector("details")).toBeNull();
});

it.each([
  ['402: {"message":"You have no credits remaining."}', "Choose a model", "models"],
  [
    '403: {"type":"FreeTierError","message":"This free tier can only be used from within its own app."}',
    "Choose a model",
    "models",
  ],
  ['404: {"message":"Model example-model does not exist"}', "Choose a model", "models"],
  ['401: {"message":"Invalid API key"}', "Replace key", "connections"],
  ["Connect a model in Settings before running bots.", "Connect a model", "connections"],
  ["Request timed out.", null, null],
  ['429: {"message":"Too many requests"}', null, null],
] as const)("offers the one action that fixes %s", (runError, label, opens) => {
  const onOpenModels = vi.fn();
  const onOpenConnections = vi.fn();
  renderComposer(async () => true, {
    runError,
    runErrorId: "failed-run",
    onOpenModels,
    onOpenConnections,
  });
  const actions = container?.querySelectorAll<HTMLButtonElement>(
    '[data-testid="composer-error-action"]',
  );
  expect(actions?.length).toBe(label ? 1 : 0);
  if (!label) return;
  expect(actions?.[0]?.textContent).toBe(label);
  act(() => actions?.[0]?.click());
  expect(onOpenModels).toHaveBeenCalledTimes(opens === "models" ? 1 : 0);
  expect(onOpenConnections).toHaveBeenCalledTimes(opens === "connections" ? 1 : 0);

  rerenderComposer({ sendError: "Could not send the message." });
  expect(container?.querySelector('[data-testid="composer-error-action"]')).toBeNull();
});

it.each([MODEL_REQUIRED_SEND_ERROR, `  ${MODEL_REQUIRED_SEND_ERROR}  `])(
  "links the missing-model send error to model settings: %s",
  (sendError) => {
    const onOpenModels = vi.fn();
    renderComposer(async () => true, { sendError, onOpenModels });
    const link = container?.querySelector<HTMLButtonElement>(
      '[data-testid="composer-error-open-models"]',
    );
    expect(link?.textContent).toBe(sendError);
    act(() => link?.click());
    expect(onOpenModels).toHaveBeenCalledOnce();

    rerenderComposer({ sendError: "Could not send the message." });
    expect(container?.querySelector('[data-testid="composer-error-open-models"]')).toBeNull();
  },
);

function pickAttachment() {
  const input = container?.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("attachment input not found");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["notes"], "notes.txt", { type: "text/plain" })],
  });
  act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
}

function type(textarea: HTMLTextAreaElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function nativeDelete(
  textarea: HTMLTextAreaElement,
  selection: [number, number],
  removed: [number, number],
  { key = "Backspace", isComposing = false } = {},
) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => textarea.setSelectionRange(...selection));
  act(() => textarea.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  act(() => {
    setValue?.call(
      textarea,
      textarea.value.slice(0, removed[0]) + textarea.value.slice(removed[1]),
    );
    textarea.setSelectionRange(removed[0], removed[0]);
    textarea.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
  });
}

function pressEnter(textarea: HTMLTextAreaElement) {
  act(() => {
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("Composer", () => {
  it.each(["Enter", "Tab", "pointer"])(
    "completes an inline bot at the caret with %s",
    async (method) => {
      const onSend = vi.fn().mockResolvedValue(true);
      const textarea = renderComposer(onSend);
      const original = "i need u to message @Bo and do this";
      type(textarea, original);
      act(() => {
        textarea.focus();
        textarea.setSelectionRange(original.indexOf(" and"), original.indexOf(" and"));
        document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
      });
      expect(container?.querySelector('[data-testid="mention-picker"]')).not.toBeNull();
      if (method === "pointer") {
        act(() => container?.querySelector<HTMLButtonElement>('[role="option"]')?.click());
      } else {
        act(() =>
          textarea.dispatchEvent(new KeyboardEvent("keydown", { key: method, bubbles: true })),
        );
      }
      expect(textarea.value).toBe("i need u to message @Bob and do this");
      expect(textarea.selectionStart).toBe("i need u to message @Bob ".length);
      expect(document.activeElement).toBe(textarea);
      pressEnter(textarea);
      await act(async () => {});
      expect(onSend).toHaveBeenCalledWith(
        "i need u to message @Bob and do this",
        [bob],
        expect.any(String),
      );
    },
  );

  it("keeps repeated inline mentions in order with one routing target", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}and then @Bo`);
    pressEnter(textarea);
    expect(textarea.value).toBe("ask @Bob and then @Bob ");
    expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(2);
    expect(container?.querySelector('[data-testid="mention-picker"]')).toBeNull();
    expect(textarea.selectionStart).toBe(textarea.value.length);
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("ask @Bob and then @Bob", [bob], expect.any(String));
  });

  it("removes stale routing when a selected token is renamed or deleted", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    type(textarea, "ask @Bobby later");
    expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(0);
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("ask @Bobby later", [], expect.any(String));
  });

  it("draws each completed mention inline in the field instead of beside it", () => {
    const textarea = renderComposer(vi.fn(), {
      mentionTargets: [{ ...bob, color: "#3366FF" }],
    });
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}now`);
    const field = container?.querySelector('[data-testid="composer-field"]');
    const card = field?.querySelector('[data-testid="mention-chip"]');
    expect(card?.textContent).toBe("@Bob");
    expect((card as HTMLElement | null)?.style.color).toBe("rgb(51, 102, 255)");
    expect(card?.closest("[inert]")?.textContent).toBe("ask @Bob now");
    expect(container?.querySelector('[aria-label="Remove mention Bob"]')).toBeNull();
    expect(textarea.className).toContain("text-transparent");

    const uploaded = "data:image/png;base64,bmV3";
    rerenderComposer({ mentionTargets: [{ ...bob, color: uploaded }] });
    expect(container?.querySelector('[data-testid="mention-chip"] img')?.getAttribute("src")).toBe(
      uploaded,
    );
  });

  it.each([
    ["Backspace at its end", [9, 9], [8, 9], "Backspace", "ask   ", 5],
    ["Delete at its start", [5, 5], [5, 6], "Delete", "ask   ", 5],
    ["Backspace inside it", [7, 7], [6, 7], "Backspace", "ask   ", 5],
    ["a selection cutting into it", [2, 7], [2, 7], "Backspace", "as ", 2],
    ["a phone keyboard deletion", [9, 9], [8, 9], "Unidentified", "ask   ", 5],
  ] as const)(
    "removes the whole mention after %s",
    (_label, selection, removed, key, value, caret) => {
      const textarea = renderComposer(vi.fn());
      type(textarea, "ask  @Bo");
      pressEnter(textarea);
      expect(textarea.value).toBe("ask  @Bob ");
      nativeDelete(textarea, [...selection], [...removed], { key });
      expect(textarea.value).toBe(value);
      expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([caret, caret]);
      expect(container?.querySelector('[data-testid="mention-chip"]')).toBeNull();
    },
  );

  it.each([
    ["the space after it", [10, 10], [9, 10], false, "ask  @Bob", 1],
    ["an IME composition edit", [9, 9], [8, 9], true, "ask  @Bo ", 0],
  ] as const)(
    "keeps the native edit for %s",
    (_label, selection, removed, isComposing, value, cards) => {
      const textarea = renderComposer(vi.fn());
      type(textarea, "ask  @Bo");
      pressEnter(textarea);
      nativeDelete(textarea, [...selection], [...removed], { isComposing });
      expect(textarea.value).toBe(value);
      expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(cards);
    },
  );

  it("moves the caret past the full token even when completion leaves text unchanged", () => {
    const textarea = renderComposer(vi.fn());
    type(textarea, "ask @Bob, please");
    act(() => {
      textarea.focus();
      textarea.setSelectionRange(7, 7);
      document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    pressEnter(textarea);
    expect(textarea.value).toBe("ask @Bob, please");
    expect(textarea.selectionStart).toBe(8);
    expect(container?.querySelector('[data-testid="mention-picker"]')).toBeNull();
  });

  it("replaces a selected bot without retaining its previous routing target", async () => {
    const bobby: ComposerMention = { kind: "bot", id: "bot-3", name: "Bobby" };
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [bob, bobby] });
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    act(() => {
      textarea.setSelectionRange(7, 7);
      document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    act(() =>
      container?.querySelector<HTMLButtonElement>('[role="option"][aria-label="@Bobby"]')?.click(),
    );
    expect(textarea.value).toBe("ask @Bobby ");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("ask @Bobby", [bobby], expect.any(String));
  });

  it.each(["bot", "group"] as const)(
    "replaces an overlapping %s name without stale routing",
    async (kind) => {
      const short: ComposerMention = { kind, id: "short", name: "Bob" };
      const long: ComposerMention = { kind: "bot", id: "long", name: "Bob Smith" };
      const onSend = vi.fn().mockResolvedValue(true);
      const textarea = renderComposer(onSend, { mentionTargets: [short, long] });
      type(textarea, "ask @Bo");
      pressEnter(textarea);
      act(() => {
        textarea.setSelectionRange(7, 7);
        document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
      });
      act(() =>
        container
          ?.querySelector<HTMLButtonElement>('[role="option"][aria-label="@Bob Smith"]')
          ?.click(),
      );
      expect(textarea.value).toBe("ask @Bob Smith ");
      expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(1);
      pressEnter(textarea);
      await act(async () => {});
      expect(onSend).toHaveBeenCalledWith("ask @Bob Smith", [long], expect.any(String));
    },
  );

  it("replaces the full existing multiword name and preserves a separate short mention", async () => {
    const smith: ComposerMention = { kind: "bot", id: "smith", name: "Bob Smith" };
    const jones: ComposerMention = { kind: "bot", id: "jones", name: "Bob Jones" };
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [bob, smith, jones] });
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}ask @Bo`);
    act(() =>
      container
        ?.querySelector<HTMLButtonElement>('[role="option"][aria-label="@Bob Smith"]')
        ?.click(),
    );
    act(() => {
      textarea.setSelectionRange(12, 12);
      document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    act(() =>
      container
        ?.querySelector<HTMLButtonElement>('[role="option"][aria-label="@Bob Jones"]')
        ?.click(),
    );
    expect(textarea.value).toBe("@Bob ask @Bob Jones ");
    nativeDelete(textarea, [4, 4], [3, 4]);
    expect(textarea.value).toBe(" ask @Bob Jones ");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("ask @Bob Jones", [jones], expect.any(String));
  });

  it("keeps Escape dismissal through a delayed native selection event", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    act(() => textarea.focus());
    type(textarea, "@Bo");
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape", bubbles: true }));
      document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    expect(container?.querySelector('[data-testid="mention-picker"]')).toBeNull();
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("@Bo", [], expect.any(String));
  });

  it("retires the replaced group identity when a bot has the same name", async () => {
    const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [group, bob] });
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    act(() => {
      textarea.setSelectionRange(7, 7);
      document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
    expect(textarea.value).toBe("ask @Bob ");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("ask @Bob", [bob], expect.any(String));
  });

  it.each(["bot", "group"])(
    "deleting only a same-name %s occurrence retires that target",
    async (deleted) => {
      const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
      const onSend = vi.fn().mockResolvedValue(true);
      const textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
      type(textarea, "ask @Bo");
      pressEnter(textarea);
      type(textarea, `${textarea.value}then @Bo`);
      act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
      type(textarea, `${textarea.value}please`);
      type(textarea, deleted === "group" ? "ask @Bob then please" : "ask then @Bob please");
      pressEnter(textarea);
      await act(async () => {});
      expect(onSend).toHaveBeenCalledWith(
        deleted === "group" ? "ask @Bob then please" : "ask then @Bob please",
        [expect.objectContaining(deleted === "group" ? bob : group)],
        expect.any(String),
      );
      const [text, mentions] = onSend.mock.calls[0]!;
      expect(
        resolveComposerSendPlan({ text, mentions, hasAttachments: false }).rerouteGroupId,
      ).toBe(deleted === "group" ? null : group.id);
    },
  );

  it.each(["bot", "group"])(
    "deleting a same-name %s card with Backspace removes only its occurrence",
    async (removed) => {
      const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
      const onSend = vi.fn().mockResolvedValue(true);
      const textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
      type(textarea, "ask @Bo");
      pressEnter(textarea);
      type(textarea, `${textarea.value}then @Bo`);
      act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
      const end = removed === "group" ? 18 : 8;
      nativeDelete(textarea, [end, end], [end - 1, end]);
      expect(textarea.value).toBe(removed === "group" ? "ask @Bob then  " : "ask  then @Bob ");
      pressEnter(textarea);
      await act(async () => {});
      expect(onSend).toHaveBeenCalledWith(
        removed === "group" ? "ask @Bob then" : "ask  then @Bob",
        [expect.objectContaining(removed === "group" ? bob : group)],
        expect.any(String),
      );
    },
  );

  it("keeps the correct identity after deleting the first of adjacent identical tokens", async () => {
    const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}@Bo`);
    act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
    act(() => {
      textarea.setSelectionRange(0, 5);
      document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
    });
    type(textarea, "@Bob ");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith(
      "@Bob",
      [expect.objectContaining(group)],
      expect.any(String),
    );
    const [text, mentions] = onSend.mock.calls[0]!;
    expect(resolveComposerSendPlan({ text, mentions, hasAttachments: false }).shouldOpenGroup).toBe(
      true,
    );
  });

  it("restores occurrence identity after remounting a persisted draft", async () => {
    const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
    const onSend = vi.fn().mockResolvedValue(true);
    let textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}then @Bo`);
    act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
    type(textarea, `${textarea.value}please`);
    act(() => root?.render(<Composer key="restored" {...composerProps} />));
    textarea = container!.querySelector("textarea")!;
    expect(textarea.value).toBe("ask @Bob then @Bob please");
    expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(2);
    type(textarea, "ask @Bob then please");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("ask @Bob then please", [bob], expect.any(String));
  });

  it("restores text and occurrence identity together after a refused send", async () => {
    const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
    const onSend = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
    type(textarea, "ask @Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}then @Bo`);
    act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
    type(textarea, `${textarea.value}please`);
    pressEnter(textarea);
    await act(async () => {});
    expect(textarea.value).toBe("ask @Bob then @Bob please");
    type(textarea, "ask @Bob then please");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[1]).toEqual([bob]);
  });

  it("restores a legacy raw same-name draft without inventing either target identity", async () => {
    localStorage.setItem("orkbot.runposerDraft.bot:bot-1", "@Bob ");
    const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
    expect(textarea.value).toBe("@Bob ");
    expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(0);
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("@Bob", [], expect.any(String));
  });

  it("sends only the bound group occurrence through cleanup after a skill prefix and whitespace trim", async () => {
    const group: ComposerMention = { kind: "group", id: "group-bob", name: "Bob" };
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, { mentionTargets: [bob, group] });
    type(textarea, "/sum");
    act(() =>
      container?.querySelector<HTMLButtonElement>('[aria-label="Skill summarize"]')?.click(),
    );
    type(textarea, "  ask @Bo");
    pressEnter(textarea);
    type(textarea, `${textarea.value}then @Bo`);
    act(() => container?.querySelectorAll<HTMLButtonElement>('[role="option"]')[1]?.click());
    type(textarea, `${textarea.value}please`);
    pressEnter(textarea);
    await act(async () => {});
    const [text, mentions] = onSend.mock.calls[0]!;
    expect(text).toBe("/summarize\nask @Bob then @Bob please");
    expect(resolveComposerSendPlan({ text, mentions, hasAttachments: false })).toMatchObject({
      trimmed: "/summarize\nask @Bob then please",
      rerouteGroupId: group.id,
      mentionPayload: [{ kind: "bot", id: bob.id }],
    });
  });

  it.each([false, true])(
    "keeps the keyboard mention selection when targets refresh (reorder: %s)",
    (reorder) => {
      const alice: ComposerMention = { kind: "bot", id: "bot-3", name: "Alice" };
      const textarea = renderComposer(vi.fn(), { mentionTargets: [alice, bob] });
      type(textarea, "@");
      act(() => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      });
      expect(container?.querySelector('[aria-selected="true"]')?.textContent).toContain("Bob");

      rerenderComposer({
        mentionTargets: reorder ? [{ ...bob }, { ...alice }] : [{ ...alice }, { ...bob }],
      });
      pressEnter(textarea);

      expect(container?.querySelector('[data-testid="mention-chip"]')?.textContent).toBe("@Bob");
      expect(container?.querySelector('[data-testid="mention-picker"]')).toBeNull();
    },
  );

  it("falls back to the first mention when the highlighted target disappears", () => {
    const alice: ComposerMention = { kind: "bot", id: "bot-3", name: "Alice" };
    const textarea = renderComposer(vi.fn(), { mentionTargets: [alice, bob] });
    type(textarea, "@");
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });

    rerenderComposer({ mentionTargets: [alice] });
    pressEnter(textarea);

    expect(container?.querySelector('[data-testid="mention-chip"]')?.textContent).toBe("@Alice");
  });

  it.each([false, true])(
    "draws an idle Send button with crisp primary surface tokens (running: %s)",
    (running) => {
      renderComposer(vi.fn(), { running });
      const send = container?.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
      expect(send?.disabled).toBe(true);
      expect(send?.className.split(" ")).toEqual(
        expect.arrayContaining([
          "bg-primary",
          "hover:bg-primary-hover",
          "disabled:bg-primary/85",
          "disabled:text-primary-foreground",
          "disabled:opacity-100",
        ]),
      );
      expect(send?.className).not.toContain("disabled:opacity-50");
    },
  );

  it("clears the draft once the message is sent", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).toHaveBeenCalledWith("hello", [], expect.any(String));
    expect(textarea.value).toBe("");
  });

  it("does not steal focus when a pending send completes", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const opener = document.createElement("button");
    document.body.append(opener);
    act(() => textarea.focus());
    type(textarea, "hello");
    pressEnter(textarea);
    act(() => opener.focus());
    await act(async () => finishSend(true));
    expect(document.activeElement).toBe(opener);
    expect(textarea.value).toBe("");
    opener.remove();
  });

  it("keeps the draft cleared when the send callback rejects", async () => {
    const onSend = vi
      .fn()
      .mockRejectedValueOnce(new Error("unknown outcome"))
      .mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(textarea.value).toBe("");
    expect(container?.querySelector("[data-testid='mention-chip']")).toBeNull();
    type(textarea, "another message");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).not.toBe(onSend.mock.calls[0]?.[2]);
  });

  it("restores the draft and its mentions when the send fails", async () => {
    let finishSend = (_sent: boolean) => {};
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const textarea = renderComposer(onSend);
    const mentionChips = () =>
      [...(container?.querySelectorAll("[data-testid='mention-chip']") ?? [])].map(
        (chip) => chip.textContent,
      );
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, "@Bob hello");
    pressEnter(textarea);
    expect(onSend).toHaveBeenCalledWith("@Bob hello", [bob], expect.any(String));
    expect(textarea.value).toBe("");
    expect(mentionChips()).toEqual([]);
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("@Bob hello");
    expect(mentionChips()).toEqual(["@Bob"]);
  });

  it("restores the chosen skill when the send fails", async () => {
    let finishSend = (_sent: boolean) => {};
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const textarea = renderComposer(onSend);
    const skillChip = () => container?.querySelector("[data-testid='skill-chip']")?.textContent;
    type(textarea, "/sum");
    act(() =>
      container?.querySelector<HTMLButtonElement>("button[aria-label='Skill summarize']")?.click(),
    );
    type(textarea, "the notes");
    pressEnter(textarea);
    expect(onSend).toHaveBeenCalledWith("/summarize\nthe notes", [], expect.any(String));
    expect(skillChip()).toBeUndefined();
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("the notes");
    expect(skillChip()).toBe("summarize");
  });

  it("merges a recovered send before the newer draft", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "hello");
    pressEnter(textarea);
    type(textarea, "newer");
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("hello\nnewer");
  });

  it("recovers the original when a newer draft was typed then cleared while sending", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "hello");
    pressEnter(textarea);
    type(textarea, "newer");
    type(textarea, "");
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("hello");
  });

  it("reuses the nonce on an unchanged retry but renews it after an edit", async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    const textarea = renderComposer(onSend);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    pressEnter(textarea);
    await act(async () => {});
    const firstNonce = onSend.mock.calls[0]?.[2];
    expect(firstNonce).toEqual(expect.any(String));
    expect(onSend.mock.calls[1]?.[2]).toBe(firstNonce);
    type(textarea, "hello edited");
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[2]?.[2]).not.toBe(firstNonce);
  });

  it("recovers the text while keeping an attachment picked during the send", async () => {
    let finishSend = (_sent: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "hello");
    pressEnter(textarea);
    pickAttachment();
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("hello");
  });

  it("restores after a rejected attachment pick and preserves the nonce on rejected retry picks", async () => {
    let finishSend = (_sent: boolean) => {};
    const onSend = vi.fn<ComponentProps<typeof Composer>["onSend"]>(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const onAttachmentPick = vi.fn(() => false);
    const textarea = renderComposer(onSend, { onAttachmentPick });
    type(textarea, "hello");
    pressEnter(textarea);
    pickAttachment();
    await act(async () => finishSend(false));
    expect(textarea.value).toBe("hello");
    pickAttachment();
    pressEnter(textarea);
    await act(async () => finishSend(false));
    expect(onAttachmentPick).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1]?.[2]).toBe(onSend.mock.calls[0]?.[2]);
  });

  const reply: ThreadMessage = {
    id: "message-1",
    threadId: "thread-1",
    seq: 1,
    role: "bot",
    blocks: [{ kind: "text", text: "original reply" }],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const replyChanges = [
    { name: "cancelled reply", props: { replyTarget: null, replyQuote: null } },
    { name: "different reply", props: { replyTarget: { ...reply, id: "message-2" } } },
    { name: "different quote", props: { replyQuote: "different quote" } },
  ];

  it.each(replyChanges)("renews the retry nonce for a $name", async ({ props }) => {
    const onSend = vi.fn().mockResolvedValue(false);
    const textarea = renderComposer(onSend, { replyTarget: reply, replyQuote: "original" });
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    rerenderComposer(props);
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).not.toBe(onSend.mock.calls[0]?.[2]);
  });

  it.each(replyChanges)(
    "recovers text without replacing a newer $name while sending",
    async ({ props }) => {
      let finishSend = (_sent: boolean) => {};
      const textarea = renderComposer(
        () =>
          new Promise<boolean>((resolve) => {
            finishSend = resolve;
          }),
        { replyTarget: reply, replyQuote: "original" },
      );
      type(textarea, "hello");
      pressEnter(textarea);
      rerenderComposer(props);
      await act(async () => finishSend(false));
      expect(textarea.value).toBe("hello");
    },
  );

  it("preserves the retry nonce when the reply object refreshes without changing its ID or quote", async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    const textarea = renderComposer(onSend, { replyTarget: reply, replyQuote: "original" });
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    rerenderComposer({ replyTarget: { ...reply } });
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).toBe(onSend.mock.calls[0]?.[2]);
  });

  it("uses a fresh nonce for another message after a successful retry", async () => {
    const onSend = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const textarea = renderComposer(onSend);
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    pressEnter(textarea);
    await act(async () => {});
    type(textarea, "hello");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend.mock.calls[1]?.[2]).toBe(onSend.mock.calls[0]?.[2]);
    expect(onSend.mock.calls[2]?.[2]).not.toBe(onSend.mock.calls[0]?.[2]);
  });

  it("restores an unsent draft when the composer remounts", () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const draftKey = "bot:draft-restore-test";
    const first = renderComposer(onSend, { draftKey });
    type(first, "unsent thought");
    expect(window.localStorage.getItem(`orkbot.runposerDraft.${draftKey}`)).toBe("unsent thought");
    act(() => root?.unmount());
    container?.remove();
    const second = renderComposer(onSend, { draftKey });
    expect(second.value).toBe("unsent thought");
  });

  it("keeps Enter as newline and Ctrl+Enter as send when enter-to-send is off", async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    const textarea = renderComposer(onSend, {
      draftKey: "bot:enter-toggle-test",
      enterToSend: false,
    });
    expect(container?.querySelector('[data-testid="composer-enter-to-send-toggle"]')).toBeNull();
    type(textarea, "line one");
    pressEnter(textarea);
    await act(async () => {});
    expect(onSend).not.toHaveBeenCalled();
    act(() => {
      textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      );
    });
    await act(async () => {});
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

it.each([true, false])(
  "keeps a pending draft recoverable across unmount (accepted: %s)",
  async (accepted) => {
    let finishSend = (_accepted: boolean) => {};
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const draftKey = "bot:pending-draft";
    const textarea = renderComposer(onSend, { draftKey });
    type(textarea, "pending text");
    pressEnter(textarea);
    expect(textarea.value).toBe("");
    expect(localStorage.getItem(`orkbot.runposerDraft.${draftKey}`)).toBe("pending text");
    act(() => root?.unmount());
    container?.remove();
    await act(async () => finishSend(accepted));
    const restored = renderComposer(vi.fn(), { draftKey });
    expect(restored.value).toBe(accepted ? "" : "pending text");
  },
);

it.each([true, false])(
  "preserves newer stored edits when a send settles (accepted: %s)",
  async (accepted) => {
    let finishSend = (_accepted: boolean) => {};
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    type(textarea, "submitted text");
    pressEnter(textarea);
    type(textarea, "newer text");
    await act(async () => finishSend(accepted));
    const expected = accepted ? "newer text" : "submitted text\nnewer text";
    expect(textarea.value).toBe(expected);
    expect(localStorage.getItem("orkbot.runposerDraft.bot:bot-1")).toBe(expected);
  },
);

it.each([true, false])(
  "settles a submission after returning to its thread (accepted: %s)",
  async (accepted) => {
    let finishSend = (_accepted: boolean) => {};
    const draftKey = "bot:return-before-settle";
    const first = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
      { draftKey },
    );
    type(first, "submitted text");
    pressEnter(first);
    act(() => root?.unmount());
    container?.remove();
    const returned = renderComposer(vi.fn(), { draftKey });
    expect(returned.value).toBe("submitted text");
    await act(async () => finishSend(accepted));
    expect(returned.value).toBe(accepted ? "" : "submitted text");
    expect(localStorage.getItem(`orkbot.runposerDraft.${draftKey}`)).toBe(
      accepted ? null : "submitted text",
    );
  },
);

it("preserves edits made after returning, even when the text matches the submission", async () => {
  let finishSend = (_accepted: boolean) => {};
  const draftKey = "bot:identical-newer-edit";
  const first = renderComposer(
    () =>
      new Promise<boolean>((resolve) => {
        finishSend = resolve;
      }),
    { draftKey },
  );
  type(first, "submitted text");
  pressEnter(first);
  act(() => root?.unmount());
  container?.remove();
  const returned = renderComposer(vi.fn(), { draftKey });
  type(returned, "edited text");
  type(returned, "submitted text");
  await act(async () => finishSend(true));
  expect(returned.value).toBe("submitted text");
  expect(localStorage.getItem(`orkbot.runposerDraft.${draftKey}`)).toBe("submitted text");
});

it("clears accepted saved text when only an attachment was picked during the send", async () => {
  let finishSend = (_accepted: boolean) => {};
  const textarea = renderComposer(
    () =>
      new Promise<boolean>((resolve) => {
        finishSend = resolve;
      }),
  );
  type(textarea, "submitted text");
  pressEnter(textarea);
  pickAttachment();
  await act(async () => finishSend(true));
  expect(textarea.value).toBe("");
  expect(localStorage.getItem("orkbot.runposerDraft.bot:bot-1")).toBeNull();
});

it.each([false, true])(
  "preserves dictation alongside a draft when sending fails (throws=%s)",
  async (throws) => {
    let finish!: (value: boolean) => void;
    let fail!: (error: Error) => void;
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    let onFinal!: (text: string) => void;
    const listen = vi.spyOn(Dictation.prototype, "listen").mockImplementation(async (options) => {
      onFinal = options.onFinal;
    });
    try {
      const textarea = renderComposer(onSend, { phoneCallsEnabled: true });
      const mic = container?.querySelector<HTMLButtonElement>('button[aria-label="Hold to talk"]');
      expect(mic).not.toBeNull();
      act(() => mic?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
      act(() => onFinal("dictated words"));
      type(textarea, "typed draft");
      await act(async () => {
        if (throws) fail(new Error("offline"));
        else finish(false);
      });
      expect(textarea.value).toBe("typed draft\ndictated words");
    } finally {
      listen.mockRestore();
    }
  },
);

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  "recovers dictation into its source after remount (throws=%s, different chat=%s)",
  async (throws, differentChat) => {
    let finish!: (accepted: boolean) => void;
    let fail!: (error: Error) => void;
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    let onFinal!: (text: string) => void;
    const listen = vi.spyOn(Dictation.prototype, "listen").mockImplementation(async (options) => {
      onFinal = options.onFinal;
    });
    try {
      const original = renderComposer(onSend, { phoneCallsEnabled: true });
      const mic = container?.querySelector<HTMLButtonElement>('button[aria-label="Hold to talk"]');
      act(() => mic?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
      act(() => onFinal("late dictation"));
      type(original, "original draft");
      act(() => root?.unmount());
      container?.remove();
      const draftKey = differentChat ? "bot:other-bot" : "bot:bot-1";
      const returned = renderComposer(vi.fn(), { draftKey });
      type(returned, "@Bo");
      pressEnter(returned);
      type(returned, "@Bob newer draft");
      const bindings = localStorage.getItem(`orkbot.runposerBindings.${draftKey}`);
      await act(async () => {
        if (throws) fail(new Error("offline"));
        else finish(false);
      });
      const expected = differentChat ? "@Bob newer draft" : "@Bob newer draft\nlate dictation";
      const storedExpected = differentChat
        ? "@Bob newer draft"
        : "@Bob newer draft\nlate dictation";
      expect(returned.value).toBe(expected);
      expect(localStorage.getItem(`orkbot.runposerDraft.${draftKey}`)).toBe(storedExpected);
      expect(
        JSON.parse(localStorage.getItem(`orkbot.runposerBindings.${draftKey}`)!).bindings,
      ).toEqual(JSON.parse(bindings!).bindings);
      if (differentChat)
        expect(localStorage.getItem("orkbot.runposerDraft.bot:bot-1")).toBe(
          "original draft\nlate dictation",
        );
      act(() => root?.unmount());
      container?.remove();
      const reloaded = renderComposer(vi.fn(), { draftKey });
      expect(reloaded.value).toBe(storedExpected);
      expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(1);
    } finally {
      listen.mockRestore();
    }
  },
);

it("ignores dictation after switching draft keys on the same instance", async () => {
  let finish!: (accepted: boolean) => void;
  let onFinal!: (text: string) => void;
  const listen = vi.spyOn(Dictation.prototype, "listen").mockImplementation(async (options) => {
    onFinal = options.onFinal;
  });
  try {
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
      {
        phoneCallsEnabled: true,
      },
    );
    const mic = container?.querySelector<HTMLButtonElement>('button[aria-label="Hold to talk"]');
    act(() => mic?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
    act(() => onFinal("late dictation"));
    rerenderComposer({ draftKey: "bot:other-bot" });
    type(textarea, "newer draft");
    await act(async () => finish(false));
    expect(textarea.value).toBe("newer draft");
    expect(localStorage.getItem("orkbot.runposerDraft.bot:other-bot")).toBe("newer draft");
    expect(localStorage.getItem("orkbot.runposerDraft.bot:bot-1")).toBe("late dictation");
  } finally {
    listen.mockRestore();
  }
});

it.each([false, true])(
  "keeps an existing binding when dictation fails (throws=%s)",
  async (throws) => {
    let finish!: (accepted: boolean) => void;
    let fail!: (error: Error) => void;
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    let onFinal!: (text: string) => void;
    let onSnapshot!: (snapshot: {
      status: "idle" | "listening" | "transcribing";
      transcript: string;
    }) => void;
    const subscribe = vi.spyOn(Dictation.prototype, "subscribe").mockImplementation((listener) => {
      onSnapshot = listener;
      return () => {};
    });
    const listen = vi.spyOn(Dictation.prototype, "listen").mockImplementation(async (options) => {
      onFinal = options.onFinal;
    });
    try {
      const textarea = renderComposer(onSend, { phoneCallsEnabled: true });
      const mic = container?.querySelector<HTMLButtonElement>('button[aria-label="Hold to talk"]');
      expect(mic).not.toBeNull();
      act(() => mic?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })));
      act(() => {
        onFinal("@Bob");
        onSnapshot({ status: "listening", transcript: "" });
        onSnapshot({ status: "idle", transcript: "" });
      });
      type(textarea, "@Bo");
      pressEnter(textarea);
      type(textarea, "@Bob");
      act(() => {
        textarea.focus();
        textarea.setSelectionRange(0, 0);
        document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
      });
      await act(async () => {
        if (throws) fail(new Error("offline"));
        else finish(false);
      });
      expect(textarea.value).toBe("@Bob\n@Bob");
      const record = JSON.parse(localStorage.getItem("orkbot.runposerBindings.bot:bot-1")!);
      expect(record.bindings).toMatchObject([{ start: 0, end: 4, mention: bob }]);
      type(textarea, "@Bob ");
      expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(1);
    } finally {
      listen.mockRestore();
      subscribe.mockRestore();
    }
  },
);

it("hides call dictation until the server enables it", () => {
  renderComposer(vi.fn().mockResolvedValue(true));
  expect(container?.querySelector('button[aria-label="Hold to talk"]')).toBeNull();
});

it("shows file confirmation only for a recognized server response", () => {
  renderComposer(async () => false, {
    sendError: "This model cannot read images. Choose a model that supports images.",
  });
  expect(
    Array.from(container!.querySelectorAll("button")).some(
      (button) => button.textContent === "Send as file",
    ),
  ).toBe(false);
  rerenderComposer({ imageConfirmation: true });
  expect(
    Array.from(container!.querySelectorAll("button")).some(
      (button) => button.textContent === "Send as file",
    ),
  ).toBe(true);
});

it("never carries file confirmation into a later run error after send error dismissal", () => {
  renderComposer(async () => false, {
    sendError: "Image input is not configured for this model.",
    imageConfirmation: true,
  });
  expect(
    Array.from(container!.querySelectorAll("button")).some(
      (button) => button.textContent === "Send as file",
    ),
  ).toBe(true);
  rerenderComposer({ sendError: null, runError: "Another failure", runErrorId: "later-run" });
  expect(
    Array.from(container!.querySelectorAll("button")).some(
      (button) => button.textContent === "Send as file",
    ),
  ).toBe(false);
});

it("invalidates confirmation on user text, attachment removal and replacement only", async () => {
  const onDraftEdited = vi.fn();
  const attachment = { id: "attachment", file: new File(["old"], "old.txt"), threadKey: "bot-1" };
  const textarea = renderComposer(async () => false, {
    onDraftEdited,
    pendingAttachments: [attachment],
  });
  type(textarea, "edited");
  expect(onDraftEdited).toHaveBeenCalledTimes(1);
  act(() => container!.querySelector<HTMLButtonElement>('[aria-label="Remove old.txt"]')!.click());
  expect(onDraftEdited).toHaveBeenCalledTimes(2);
  pickAttachment();
  expect(onDraftEdited).toHaveBeenCalledTimes(3);
  onDraftEdited.mockClear();
  await act(async () => pressEnter(textarea));
  expect(textarea.value).toBe("edited");
  expect(onDraftEdited).not.toHaveBeenCalled();
});

it("shows an image confirmation as a warning with file and model actions", () => {
  const onOpenModels = vi.fn();
  renderComposer(async () => false, {
    sendError: "This model cannot read images. Choose a model that supports images.",
    imageConfirmation: true,
    onOpenModels,
  });
  const error = container!.querySelector('[data-testid="composer-error"]')!;
  expect(error.className).toContain("text-warning");
  expect(error.className).not.toContain("text-destructive");
  const buttons = Array.from(error.querySelectorAll("button"));
  expect(buttons.map((button) => button.textContent)).toEqual(
    expect.arrayContaining(["Send as file", "Change model"]),
  );
  const note = Array.from(error.querySelectorAll("p")).find(
    (element) => element.textContent === "The bot can use the file but won't see the picture.",
  );
  expect(note).toBeDefined();
  const sendAsFile = buttons.find((button) => button.textContent === "Send as file")!;
  expect(sendAsFile.getAttribute("aria-describedby")).toBe(note!.id);
  act(() => buttons.find((button) => button.textContent === "Change model")!.click());
  expect(onOpenModels).toHaveBeenCalledOnce();
  expect(container!.querySelector('[aria-label="Dismiss error"]')).not.toBeNull();

  rerenderComposer({ sendError: "Could not send the message.", imageConfirmation: false });
  expect(error.className).toContain("text-destructive");
  expect(error.className).not.toContain("text-warning");
  expect(error.textContent).not.toContain("The bot can use the file but won't see the picture.");
  expect(
    Array.from(error.querySelectorAll("button")).some(
      (button) => button.textContent === "Change model",
    ),
  ).toBe(false);
});

it("accepts file drops in transparent padding only during file drags", () => {
  const onAttachmentPick = vi.fn(() => true);
  renderComposer(async () => true, { onAttachmentPick });
  const fieldset = container!.querySelector("fieldset")!;
  const dispatchDrag = (target: EventTarget, type: string, dataTransfer: object) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
    act(() => target.dispatchEvent(event));
  };
  dispatchDrag(window, "dragenter", { types: ["text/plain"], items: [] });
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
  const files = [new File(["example"], "example.txt", { type: "text/plain" })];
  const dataTransfer = { types: ["Files"], items: [], files };
  dispatchDrag(window, "dragenter", dataTransfer);
  expect(fieldset.classList.contains("pointer-events-auto")).toBe(true);
  dispatchDrag(fieldset, "dragover", dataTransfer);
  expect(fieldset.dataset.dragging).toBe("files");
  dispatchDrag(fieldset, "drop", dataTransfer);
  expect(onAttachmentPick).toHaveBeenCalledExactlyOnceWith(files);
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
  expect(fieldset.dataset.dragging).toBeUndefined();
  dispatchDrag(window, "dragenter", dataTransfer);
  dispatchDrag(window, "dragleave", dataTransfer);
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
  dispatchDrag(window, "dragenter", dataTransfer);
  dispatchDrag(window, "dragend", dataTransfer);
  expect(fieldset.classList.contains("pointer-events-none")).toBe(true);
});

it("stops the running reply on Escape, but lets Escape close the mention picker first", () => {
  const onStop = vi.fn(async () => {});
  const textarea = renderComposer(async () => true, { onStop });
  const pressEscape = () =>
    act(() =>
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );

  pressEscape();
  expect(onStop).not.toHaveBeenCalled();

  rerenderComposer({ running: true });
  pressEscape();
  expect(onStop).toHaveBeenCalledTimes(1);

  type(textarea, "@");
  pressEscape();
  expect(onStop).toHaveBeenCalledTimes(1);

  type(textarea, "/sum");
  expect(container?.querySelector('[aria-label="Skill summarize"]')).not.toBeNull();
  pressEscape();
  expect(onStop).toHaveBeenCalledTimes(1);
  expect(container?.querySelector('[aria-label="Skill summarize"]')).toBeNull();

  act(() =>
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true }),
    ),
  );
  expect(onStop).toHaveBeenCalledTimes(1);
});

it.each([10, -30, window.innerHeight - 10])(
  "records an intersecting run error at top %s once uncovered and stops hit testing",
  async (top) => {
    let fire: ((entries: Array<{ isIntersecting: boolean }>) => void) | undefined;
    const onRunErrorPresented = vi.fn();
    const original = globalThis.IntersectionObserver;
    class FakeIntersectionObserver {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        fire = callback;
      }
      observe(target: Element) {
        const callback = fire;
        fire = (entries) => callback?.(entries.map((entry) => ({ ...entry, target })));
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const rect = {
      width: 200,
      height: 40,
      top,
      left: 10,
      bottom: top + 40,
      right: 210,
      x: 10,
      y: top,
      toJSON: () => ({}),
    } as DOMRect;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
    let covered = true;
    const pointSpy = vi.fn((x: number, y: number) =>
      x < 0 || x >= window.innerWidth || y < 0 || y >= window.innerHeight
        ? null
        : covered
          ? document.body
          : document.querySelector('[data-testid="composer-error"]'),
    );
    Object.defineProperty(document, "elementFromPoint", {
      value: pointSpy,
      configurable: true,
      writable: true,
    });
    try {
      renderComposer(async () => true, {
        runError: "Something failed.",
        runErrorId: "run-1",
        onRunErrorPresented,
      });

      // Off screen: nothing is marked.
      act(() => fire?.([{ isIntersecting: false }]));
      expect(onRunErrorPresented).not.toHaveBeenCalled();

      act(() => fire?.([{ isIntersecting: true }]));
      expect(onRunErrorPresented).not.toHaveBeenCalled();
      expect(pointSpy).toHaveBeenCalledTimes(1);
      expect(pointSpy).toHaveBeenLastCalledWith(
        110,
        (Math.max(0, top) + Math.min(window.innerHeight, top + 40)) / 2,
      );

      // The last entry wins when a fast scroll enters and leaves in one batch.
      act(() => fire?.([{ isIntersecting: true }, { isIntersecting: false }]));
      await act(async () => {
        document.body.setAttribute("data-uncovered", "false");
        document.dispatchEvent(new Event("transitionend"));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(pointSpy).toHaveBeenCalledTimes(1);
      expect(onRunErrorPresented).not.toHaveBeenCalled();

      act(() => fire?.([{ isIntersecting: true }]));
      expect(pointSpy).toHaveBeenCalledTimes(2);
      covered = false;
      await act(async () => {
        document.body.setAttribute("data-uncovered", "true");
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(onRunErrorPresented).toHaveBeenCalledExactlyOnceWith("run-1");
      expect(pointSpy).toHaveBeenCalledTimes(3);

      await act(async () => {
        document.body.removeAttribute("data-uncovered");
        document.dispatchEvent(new Event("transitionend"));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      expect(pointSpy).toHaveBeenCalledTimes(3);

      // A second entry for the same card does not report it twice.
      act(() => fire?.([{ isIntersecting: true }]));
      expect(onRunErrorPresented).toHaveBeenCalledTimes(1);
    } finally {
      rectSpy.mockRestore();
      Reflect.deleteProperty(document, "elementFromPoint");
      vi.stubGlobal("IntersectionObserver", original);
    }
  },
);

it("answers the page, not an earlier picked message, when the page's reply button fills it", () => {
  const onClearReply = vi.fn();
  renderComposer(vi.fn(), {
    onClearReply,
    replyTarget: {
      id: "message-1",
      threadId: "thread-1",
      seq: 1,
      role: "bot",
      blocks: [{ kind: "text", text: "earlier" }],
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const session = createPageSession();
  session.dock.set({ page: { id: "page-1", title: "Plan" } });
  act(() =>
    root?.render(
      <PagesProvider value={{ open: () => {}, session }}>
        <Composer {...composerProps} />
      </PagesProvider>,
    ),
  );
  act(() => session.offerReply("Mark task 3 done"));
  expect(onClearReply).toHaveBeenCalledTimes(1);
  expect(container?.querySelector("textarea")?.value).toBe("Mark task 3 done");
  expect(document.activeElement).toBe(container?.querySelector("textarea"));
});

it("keeps a newer skill and both mention bindings when a failed skill send is merged", async () => {
  let finish!: (accepted: boolean) => void;
  const onSend = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  const textarea = renderComposer(onSend, {
    agentSkills: [summarize, { ...summarize, id: "rewrite", name: "rewrite" }],
  });
  type(textarea, "/sum");
  act(() =>
    container?.querySelector<HTMLButtonElement>("button[aria-label='Skill summarize']")?.click(),
  );
  type(textarea, "@Bo");
  pressEnter(textarea);
  type(textarea, "@Bob first");
  pressEnter(textarea);
  type(textarea, "/rew");
  act(() =>
    container?.querySelector<HTMLButtonElement>("button[aria-label='Skill rewrite']")?.click(),
  );
  type(textarea, "@Bo");
  pressEnter(textarea);
  type(textarea, "@Bob new");
  await act(async () => finish(false));
  expect(textarea.value).toBe("/summarize\n@Bob first\n@Bob new");
  expect(container?.querySelector('[data-testid="skill-chip"]')?.textContent).toBe("rewrite");
  const saved = JSON.parse(localStorage.getItem("orkbot.runposerBindings.bot:bot-1")!);
  expect(
    saved.bindings.map((binding: { start: number; end: number }) => [binding.start, binding.end]),
  ).toEqual([
    [11, 15],
    [22, 26],
  ]);
});

it("cannot recreate an old recording draft after another window changes the login namespace", async () => {
  let finish!: (accepted: boolean) => void;
  let final!: (text: string) => void;
  const listen = vi.spyOn(Dictation.prototype, "listen").mockImplementation(async (options) => {
    final = options.onFinal;
  });
  try {
    renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
      { phoneCallsEnabled: true },
    );
    act(() =>
      container
        ?.querySelector<HTMLButtonElement>('button[aria-label="Hold to talk"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })),
    );
    act(() => final("old private words"));
    localStorage.setItem("orkbot.composerDraftNamespace", "replacement-login");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: "orkbot.composerDraftNamespace",
        newValue: "replacement-login",
      }),
    );
    await act(async () => finish(false));
    expect(localStorage.getItem("orkbot.runposerDraft.bot:bot-1")).toBeNull();
  } finally {
    listen.mockRestore();
  }
});

it("finishes an in-flight transcription into its original draft after navigation without sending in the new chat", async () => {
  let final!: (text: string) => void;
  const listen = vi.spyOn(Dictation.prototype, "listen").mockImplementation(async function (
    this: Dictation,
    options,
  ) {
    final = options.onFinal;
    Object.defineProperty(this, "state", {
      configurable: true,
      get: () => ({ status: "transcribing", transcript: "" }),
    });
  });
  const send = vi.fn();
  try {
    const source = renderComposer(send, { phoneCallsEnabled: true });
    act(() =>
      container
        ?.querySelector<HTMLButtonElement>('button[aria-label="Hold to talk"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })),
    );
    type(source, "original draft");
    act(() => root?.unmount());
    container?.remove();
    const destination = renderComposer(send, { draftKey: "bot:destination" });
    type(destination, "new chat words");
    await act(async () => final("source transcription"));
    expect(send).not.toHaveBeenCalled();
    expect(destination.value).toBe("new chat words");
    expect(localStorage.getItem("orkbot.runposerDraft.bot:bot-1")).toBe(
      "original draft\nsource transcription",
    );
    expect(localStorage.getItem("orkbot.runposerDraft.bot:destination")).toBe("new chat words");
  } finally {
    listen.mockRestore();
  }
});

it("keeps newer text and mention identities in memory when the login namespace cannot be saved", async () => {
  let finish!: (accepted: boolean) => void;
  const unavailable = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage full");
  });
  try {
    const textarea = renderComposer(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, "@Bob old");
    pressEnter(textarea);
    type(textarea, "@Bo");
    pressEnter(textarea);
    type(textarea, "@Bob new");
    await act(async () => finish(false));
    expect(textarea.value).toBe("@Bob old\n@Bob new");
    expect(container?.querySelectorAll('[data-testid="mention-chip"]')).toHaveLength(2);
  } finally {
    unavailable.mockRestore();
  }
});

it("identifies the current routine without changing the stop operation", async () => {
  const onStop = vi.fn(async () => {});
  renderComposer(async () => true, {
    running: true,
    routineWork: { names: ["Morning report"], stopName: "Morning report", stopAll: false },
    onStop,
  });
  expect(container?.textContent).toContain("Morning report");
  const stop = container?.querySelector<HTMLButtonElement>(
    'button[aria-label="Stop Morning report"]',
  );
  expect(stop).not.toBeNull();
  await act(async () => stop?.click());
  expect(onStop).toHaveBeenCalledOnce();
});

it("lists multiple routine names and keeps Stop global for mixed active work", async () => {
  const onStop = vi.fn(async () => {});
  renderComposer(async () => true, {
    running: true,
    routineWork: { names: ["Morning report", "Evening report"], stopName: null, stopAll: true },
    onStop,
  });
  expect(container?.textContent).toContain("Morning report, Evening report");
  const stop = container?.querySelector<HTMLButtonElement>('button[aria-label="Stop all"]');
  expect(stop).not.toBeNull();
  await act(async () => stop?.click());
  expect(onStop).toHaveBeenCalledOnce();
  rerenderComposer({ running: false });
  expect(container?.querySelector('[data-testid="active-routine-context"]')).toBeNull();
});

it("attaches screenshots pasted via clipboardData.items and drops from dataTransfer.items", () => {
  const onAttachmentPick = vi.fn(() => true);
  const textarea = renderComposer(async () => true, { onAttachmentPick });

  const screenshot = new File([new Uint8Array([137, 80, 78, 71])], "", { type: "image/png" });
  const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(pasteEvent, "clipboardData", {
    value: {
      files: [] as unknown as FileList,
      items: [{ kind: "file", getAsFile: () => screenshot }],
      getData: () => "",
    },
  });
  act(() => {
    textarea.dispatchEvent(pasteEvent);
  });
  expect(pasteEvent.defaultPrevented).toBe(true);
  expect(onAttachmentPick).toHaveBeenCalledTimes(1);
  const [pastedFiles] = onAttachmentPick.mock.calls[0]! as unknown as [File[]];
  expect(pastedFiles).toHaveLength(1);
  expect(pastedFiles[0]!.name).toBe("pasted-image.png");
  expect(pastedFiles[0]!.type).toBe("image/png");

  onAttachmentPick.mockClear();
  const dropped = new File(["doc"], "notes.md", { type: "text/markdown" });
  const fieldset = container!.querySelector("fieldset")!;
  const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(dropEvent, "dataTransfer", {
    value: {
      types: ["Files"],
      files: [] as unknown as FileList,
      items: [{ kind: "file", getAsFile: () => dropped }],
    },
  });
  act(() => {
    fieldset.dispatchEvent(dropEvent);
  });
  expect(dropEvent.defaultPrevented).toBe(true);
  expect(onAttachmentPick).toHaveBeenCalledWith([dropped]);
});

it("uses native desktop clipboard fallback on empty paste or Ctrl+V without DOM paste, and handles guarded window pastes", async () => {
  const onAttachmentPick = vi.fn(() => true);
  const readImage = vi.fn(async () => ({
    name: "pasted-image.png",
    mimeType: "image/png",
    dataBase64: btoa("PNG"),
  }));
  (window as { orkbotDesktop?: unknown }).orkbotDesktop = {
    clipboard: { readImage },
  };
  try {
    const textarea = renderComposer(async () => true, { onAttachmentPick });

    // 1. Empty DOM paste triggers native GTK/desktop fallback.
    const emptyPaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(emptyPaste, "clipboardData", {
      value: { files: [], items: [], getData: () => "" },
    });
    await act(async () => {
      textarea.dispatchEvent(emptyPaste);
      await Promise.resolve();
    });
    expect(readImage).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(onAttachmentPick).toHaveBeenCalledTimes(1));

    // 2. Ctrl+V without any DOM paste event triggers delayed desktop fallback.
    onAttachmentPick.mockClear();
    vi.useFakeTimers();
    try {
      act(() => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }),
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(readImage).toHaveBeenCalledTimes(2);
      expect(onAttachmentPick).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    // 3. Window-level paste outside inputs attaches, while input/dialog/computer screen ignores.
    onAttachmentPick.mockClear();
    const transcriptTarget = document.createElement("div");
    const otherInput = document.createElement("input");
    const screen = document.createElement("div");
    screen.setAttribute("data-computer-screen", "true");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogBody = document.createElement("div");
    dialog.append(dialogBody);
    document.body.append(transcriptTarget, otherInput, screen, dialog);

    try {
      const makeWindowPaste = () => {
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", {
          value: {
            files: [new File(["img"], "shot.png", { type: "image/png" })],
            items: [],
            getData: () => "",
          },
        });
        return event;
      };

      const ignoredInputEvent = makeWindowPaste();
      act(() => {
        otherInput.dispatchEvent(ignoredInputEvent);
        screen.dispatchEvent(makeWindowPaste());
        dialogBody.dispatchEvent(makeWindowPaste());
      });
      expect(onAttachmentPick).not.toHaveBeenCalled();

      dialog.remove();
      const acceptedEvent = makeWindowPaste();
      act(() => {
        transcriptTarget.dispatchEvent(acceptedEvent);
      });
      expect(acceptedEvent.defaultPrevented).toBe(true);
      expect(onAttachmentPick).toHaveBeenCalledTimes(1);
    } finally {
      transcriptTarget.remove();
      otherInput.remove();
      screen.remove();
      dialog.remove();
    }
  } finally {
    delete (window as { orkbotDesktop?: unknown }).orkbotDesktop;
  }
});

it("prevents dropping raw file:// URI paths into the composer textarea", () => {
  const onAttachmentPick = vi.fn(() => true);
  const textarea = renderComposer(async () => true, { onAttachmentPick });
  const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(dropEvent, "dataTransfer", {
    value: {
      types: ["text/uri-list", "text/plain"],
      items: [],
      files: [],
      getData: (type: string) =>
        type === "text/uri-list" ? "file:///home/user/screenshot.png\r\n" : "",
    },
  });
  act(() => {
    textarea.dispatchEvent(dropEvent);
  });
  expect(dropEvent.defaultPrevented).toBe(true);
  expect(onAttachmentPick).not.toHaveBeenCalled();
});
