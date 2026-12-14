// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { useLinkFavicon } from "@orkbot/chat-ui/web";
import type { McpServer } from "@orkbot/contracts";
import {
  ATLASSIAN_ACCENT_BLUE,
  DEFAULT_MCP_BRAND_COLORS,
  EXTRA_MCP_BRAND_COLORS,
  FIGMA_BRAND_COLORS,
  GITLAB_BRAND_COLORS,
  LINEAR_BRAND_COLORS,
  NOTION_BRAND_COLORS,
  SENTRY_BRAND_COLORS,
  STRIPE_BRAND_COLORS,
  SUPABASE_BRAND_COLORS,
} from "./brand-colors";
import type { CuratedRemoteMcpId, CuratedRemoteMcpPreset } from "./remote-mcp-presets";
import {
  CURATED_REMOTE_MCP_PRESETS,
  findCuratedPresetForServer,
  mcpServerSiteOrigin,
} from "./remote-mcp-presets";

export type McpIconSize = "sm" | "md" | "lg";

const SIZE_CLASSES: Record<
  McpIconSize,
  { box: string; svg: string; fallbackText: string; imgPad: string }
> = {
  sm: {
    box: "h-6 w-6 rounded-lg",
    svg: "h-3.5 w-3.5",
    fallbackText: "text-[11px]",
    imgPad: "p-0.5",
  },
  md: {
    box: "h-9 w-9 rounded-xl",
    svg: "h-5 w-5",
    fallbackText: "text-sm",
    imgPad: "p-1",
  },
  lg: {
    box: "h-14 w-14 rounded-2xl",
    svg: "h-8 w-8",
    fallbackText: "text-xl",
    imgPad: "p-1.5",
  },
};

/** Full-color brand icon badge for curated 1-click Remote MCP integrations. */
export function RemoteMcpBrandIcon({
  id,
  size = "md",
}: {
  id: CuratedRemoteMcpId;
  size?: McpIconSize;
}) {
  const { box, svg } = SIZE_CLASSES[size];
  switch (id) {
    case "notion":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-favicon-plate`}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M4.46 4.74c.54.44.75.41 1.77.34l9.6-.58c.2 0 .03-.2-.03-.24l-1.6-1.15c-.47-.34-.96-.44-1.7-.37L3.96 3.38c-.31.03-.37.24-.24.37l.74.99ZM5.35 7.46v10.97c0 .6.3.82.97.78l10.56-.62c.68-.03.75-.44.75-.92V6.75c0-.48-.17-.75-.58-.71l-11.02.65c-.44.03-.68.27-.68.77Zm10.58.47c.07.31 0 .61-.31.65l-.51.1v8.1c-.44.24-.85.37-1.19.37-.55 0-.68-.17-1.09-.82l-3.34-5.24v5.07l1.05.24s0 .61-.85.61l-2.34.14c-.07-.14 0-.48.24-.54l.61-.17V8.72l-.85-.07c-.07-.31.1-.75.58-.78l2.51-.17 3.47 5.31V8.32l-.89-.1c-.07-.37.21-.64.55-.68l2.46-.14Z"
              fill={NOTION_BRAND_COLORS.ink}
            />
          </svg>
        </div>
      );
    case "figma":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-favicon-plate`}
        >
          <svg viewBox="0 0 38 57" className={svg} aria-hidden="true">
            <path
              d="M19 28.5A9.5 9.5 0 1 1 28.5 19a9.5 9.5 0 0 1-9.5 9.5Z"
              fill={FIGMA_BRAND_COLORS.blue}
            />
            <path
              d="M9.5 47.5A9.5 9.5 0 0 1 19 38v9.5a9.5 9.5 0 0 1-9.5 0Z"
              fill={FIGMA_BRAND_COLORS.green}
            />
            <path d="M19 0v19h9.5a9.5 9.5 0 1 0 0-19H19Z" fill={FIGMA_BRAND_COLORS.coral} />
            <path
              d="M0 9.5A9.5 9.5 0 0 0 9.5 19H19V0H9.5A9.5 9.5 0 0 0 0 9.5Z"
              fill={FIGMA_BRAND_COLORS.red}
            />
            <path
              d="M0 28.5A9.5 9.5 0 0 0 9.5 38H19V19H9.5A9.5 9.5 0 0 0 0 28.5Z"
              fill={FIGMA_BRAND_COLORS.purple}
            />
          </svg>
        </div>
      );
    case "linear":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: LINEAR_BRAND_COLORS.indigo }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M3.15 13.73a9.52 9.52 0 0 0 7.12 7.12l-7.12-7.12Zm-.53-2.55 10.2 10.2a9.56 9.56 0 0 1-2.06.42L2.2 13.24a9.56 9.56 0 0 1 .42-2.06Zm.95-2.36 11.61 11.61c.5-.23.98-.5 1.43-.82L4.39 7.39c-.32.45-.59.93-.82 1.43Zm2.03-2.43 12.01 12.01a9.5 9.5 0 1 0-12.01-12.01Z"
              fill={LINEAR_BRAND_COLORS.mark}
            />
          </svg>
        </div>
      );
    case "sentry":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-favicon-plate`}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M13.18 3.63a1.36 1.36 0 0 0-2.36 0L7.17 9.95a.4.4 0 0 0 .35.6h.82a7.2 7.2 0 0 1 7.2 7.2v.88h.91a.4.4 0 0 0 .35-.6l-3.62-6.27-1.15 2 1.77 3.07a5.6 5.6 0 0 0-5.44-4.78l1.64-2.84 2-3.46 5.83 10.1a1.36 1.36 0 0 1-1.18 2.04h-2.81a8.8 8.8 0 0 0-8.65-7.43l-1.14 1.98a6.8 6.8 0 0 1 6.23 5.45H3.99a1.36 1.36 0 0 1-1.18-2.04l.61-1.06a1.1 1.1 0 1 0-1.91-1.1l-.61 1.06a3.56 3.56 0 0 0 3.09 5.34h7.15a9.6 9.6 0 0 0-.12-1.8H8.35a4.8 4.8 0 0 0-3.13-2.9l1.02-1.76a6.8 6.8 0 0 1 6.72 6.46h3.68a3.56 3.56 0 0 0 3.09-5.34L13.18 3.63Z"
              fill={SENTRY_BRAND_COLORS.violet}
            />
            <circle cx="12" cy="15.5" r="1.5" fill={SENTRY_BRAND_COLORS.accent} />
          </svg>
        </div>
      );
    case "stripe":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: STRIPE_BRAND_COLORS.blurple }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M11.2 9.45c0-.66.55-.92 1.45-.92 1.3 0 2.94.4 4.24 1.1V5.74A11.3 11.3 0 0 0 12.65 5C9.2 5 6.9 6.8 6.9 9.8c0 4.68 6.44 3.93 6.44 5.95 0 .78-.68 1.04-1.63 1.04-1.41 0-3.21-.58-4.64-1.36v3.94c1.58.68 3.18.97 4.64.97 3.54 0 5.98-1.75 5.98-4.8-.02-5.05-6.49-4.15-6.49-6.09Z"
              fill={STRIPE_BRAND_COLORS.mark}
            />
          </svg>
        </div>
      );
    case "supabase":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: SUPABASE_BRAND_COLORS.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M13.53 20.68c-.51.64-1.54.29-1.56-.53L11.79 12h8.18c1.48 0 2.31 1.71 1.39 2.87l-7.83 5.81Z"
              fill={SUPABASE_BRAND_COLORS.emeraldDark}
            />
            <path
              d="M10.47 3.32c.51-.64 1.54-.29 1.56.53L12.21 12H4.03c-1.48 0-2.31-1.71-1.39-2.87l7.83-5.81Z"
              fill={SUPABASE_BRAND_COLORS.emerald}
            />
          </svg>
        </div>
      );
    case "github": {
      const colors = EXTRA_MCP_BRAND_COLORS.github;
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: colors.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.09.68-.22.68-.49 0-.24-.01-1.05-.01-1.91-2.51.47-3.16-.62-3.36-1.2-.11-.3-.6-1.2-1.03-1.44-.35-.19-.85-.66-.01-.67.79-.01 1.35.74 1.54 1.05.9 1.55 2.34 1.11 2.91.85.09-.67.35-1.11.64-1.37-2.22-.26-4.55-1.14-4.55-5.06 0-1.12.39-2.04 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05a9.35 9.35 0 0 1 5 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.71 1.03 1.62 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.93.68 1.88 0 1.36-.01 2.45-.01 2.79 0 .27.18.59.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z"
              fill={colors.ink}
            />
          </svg>
        </div>
      );
    }
    case "atlassian": {
      const colors = EXTRA_MCP_BRAND_COLORS.atlassian;
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: colors.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M7.6 11.4a.8.8 0 0 0-1.35.15l-3.1 6.2a.8.8 0 0 0 .72 1.16h4.45c.33 0 .64-.2.75-.52.9-2.6.46-5.73-1.47-7Z"
              fill={ATLASSIAN_ACCENT_BLUE}
            />
            <path
              d="M12.7 4.4c-1.4 2.2-1.5 5.1-.35 7.45l2.8 5.9a.8.8 0 0 0 .72.46h4.42a.8.8 0 0 0 .72-1.15l-6.9-12.66a.8.8 0 0 0-1.41 0Z"
              fill={colors.ink}
            />
          </svg>
        </div>
      );
    }
    case "vercel": {
      const colors = EXTRA_MCP_BRAND_COLORS.vercel;
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: colors.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path d="M12 4.5 21 19.5H3L12 4.5Z" fill={colors.ink} />
          </svg>
        </div>
      );
    }
    case "gitlab":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-favicon-plate`}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M21.4 13.6 20.2 9.9 17.8 2.6a.45.45 0 0 0-.86 0l-2.4 7.3H9.46L7.06 2.6a.45.45 0 0 0-.86 0L3.8 9.9 2.6 13.6a.9.9 0 0 0 .33 1l9.07 6.6 9.07-6.6a.9.9 0 0 0 .33-1Z"
              fill={GITLAB_BRAND_COLORS.red}
            />
            <path d="M12 21.2 14.54 9.9H9.46L12 21.2Z" fill={GITLAB_BRAND_COLORS.orange} />
          </svg>
        </div>
      );
    case "cloudflare":
    case "cloudflare-docs": {
      const colors = EXTRA_MCP_BRAND_COLORS[id];
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: colors.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              d="M16.9 16.8H6.5a2.9 2.9 0 0 1-.4-5.76 4.4 4.4 0 0 1 8.58-.9 3.1 3.1 0 0 1 2.22 6.66Z"
              fill={colors.ink}
            />
          </svg>
        </div>
      );
    }
    default: {
      const colors =
        id in EXTRA_MCP_BRAND_COLORS
          ? EXTRA_MCP_BRAND_COLORS[id as keyof typeof EXTRA_MCP_BRAND_COLORS]
          : DEFAULT_MCP_BRAND_COLORS;
      const label = CURATED_REMOTE_MCP_PRESETS.find((preset) => preset.id === id)?.name ?? id;
      const letter = label[0]?.toUpperCase() ?? "M";
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: colors.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <circle
              cx="12"
              cy="12"
              r="9.5"
              fill="none"
              stroke={colors.ink}
              strokeOpacity="0.3"
              strokeWidth="1.5"
            />
            <text
              x="12"
              y="16"
              textAnchor="middle"
              fontSize="12"
              fontWeight="700"
              fontFamily="system-ui, sans-serif"
              fill={colors.ink}
            >
              {letter}
            </text>
          </svg>
        </div>
      );
    }
  }
}

function McpFaviconOrInitial({
  name,
  endpoint,
  size,
}: {
  name: string;
  endpoint?: string | null;
  size: McpIconSize;
}) {
  const origin = mcpServerSiteOrigin(endpoint);
  const favicon = useLinkFavicon(origin ?? "");
  const { box, fallbackText, imgPad } = SIZE_CLASSES[size];
  if (favicon.icon) {
    return (
      <img
        src={favicon.icon}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => favicon.unusable()}
        className={`${box} shrink-0 border border-border/60 bg-favicon-plate object-contain ${imgPad}`}
      />
    );
  }
  return (
    <div
      className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-accent ${fallbackText} font-semibold text-foreground`}
    >
      {name[0]?.toUpperCase()}
    </div>
  );
}

/** Shared MCP server icon: full-color SVG for curated presets, endpoint favicon or initial otherwise. */
export function McpServerIcon({
  server,
  preset,
  size = "md",
}: {
  server?: Pick<McpServer, "name" | "slug" | "endpoint" | "installId">;
  preset?: CuratedRemoteMcpPreset;
  size?: McpIconSize;
}) {
  const matched = preset ?? (server ? findCuratedPresetForServer(server) : undefined);
  if (matched) return <RemoteMcpBrandIcon id={matched.id} size={size} />;
  return (
    <McpFaviconOrInitial
      name={server?.name ?? preset?.name ?? "?"}
      endpoint={server?.endpoint}
      size={size}
    />
  );
}
