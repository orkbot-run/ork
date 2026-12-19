// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

import { GOOGLE_BRAND_COLORS, MANAGED_BRAND_COLORS } from "./brand-colors";
import type { ManagedIntegrationId } from "./managed-integration-presets";
import type { McpIconSize } from "./RemoteMcpBrandIcon";

const SIZE_CLASSES: Record<McpIconSize, { box: string; svg: string }> = {
  sm: { box: "h-6 w-6 rounded-lg", svg: "h-3.5 w-3.5" },
  md: { box: "h-9 w-9 rounded-xl", svg: "h-5 w-5" },
  lg: { box: "h-14 w-14 rounded-2xl", svg: "h-8 w-8" },
};

/** Full-color brand badge matching RemoteMcpBrandIcon sizes for central OAuth integrations. */
export function ManagedIntegrationBrandIcon({
  id,
  size = "md",
}: {
  id: ManagedIntegrationId;
  size?: McpIconSize;
}) {
  const { box, svg } = SIZE_CLASSES[size];
  switch (id) {
    case "gmail":
    case "google-calendar":
    case "google-drive":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-favicon-plate`}
        >
          {id === "google-calendar" ? (
            <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
              <rect
                x="3"
                y="4"
                width="18"
                height="17"
                rx="3"
                fill="none"
                stroke={GOOGLE_BRAND_COLORS.blue}
                strokeWidth="2.2"
              />
              <path d="M3 9h18" stroke={GOOGLE_BRAND_COLORS.red} strokeWidth="2.2" />
              <rect x="7" y="12" width="4" height="4" rx="0.8" fill={GOOGLE_BRAND_COLORS.green} />
              <rect x="13" y="12" width="4" height="4" rx="0.8" fill={GOOGLE_BRAND_COLORS.yellow} />
            </svg>
          ) : id === "google-drive" ? (
            <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
              <path d="M8.5 3.5h7l5.5 9.5h-7L8.5 3.5Z" fill={GOOGLE_BRAND_COLORS.yellow} />
              <path d="M3 13l3.5 6h11l3.5-6H3Z" fill={GOOGLE_BRAND_COLORS.blue} />
              <path d="M8.5 3.5 3 13l3.5 6L12 9.5 8.5 3.5Z" fill={GOOGLE_BRAND_COLORS.green} />
            </svg>
          ) : (
            <svg viewBox="0 0 48 48" className={svg} aria-hidden="true">
              <path
                fill={GOOGLE_BRAND_COLORS.red}
                d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
              />
              <path
                fill={GOOGLE_BRAND_COLORS.blue}
                d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
              />
              <path
                fill={GOOGLE_BRAND_COLORS.yellow}
                d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
              />
              <path
                fill={GOOGLE_BRAND_COLORS.green}
                d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
              />
            </svg>
          )}
        </div>
      );
    case "slack":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: MANAGED_BRAND_COLORS.slack.plate }}
        >
          <svg viewBox="0 0 24 24" className={svg} aria-hidden="true">
            <path
              fill={MANAGED_BRAND_COLORS.slack.blue}
              d="M6 15a2 2 0 1 1-2-2h2v2Zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5Z"
            />
            <path
              fill={MANAGED_BRAND_COLORS.slack.green}
              d="M9 6a2 2 0 1 1 2-2v2H9Zm0 1a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4h5Z"
            />
            <path
              fill={MANAGED_BRAND_COLORS.slack.yellow}
              d="M18 9a2 2 0 1 1 2 2h-2V9Zm-1 0a2 2 0 1 1-4 0V4a2 2 0 1 1 4 0v5Z"
            />
            <path
              fill={MANAGED_BRAND_COLORS.slack.red}
              d="M15 18a2 2 0 1 1-2 2v-2h2Zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5Z"
            />
          </svg>
        </div>
      );
    case "hubspot":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: MANAGED_BRAND_COLORS.hubspot.plate }}
        >
          <svg
            viewBox="0 0 24 24"
            className={svg}
            fill="none"
            stroke={MANAGED_BRAND_COLORS.hubspot.ink}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="15" cy="13" r="3.5" />
            <circle cx="15" cy="5.5" r="1.5" />
            <circle cx="7.5" cy="10" r="1.5" />
            <circle cx="8.5" cy="18.5" r="1.5" />
            <path d="M15 7v2.5M9 10.6l2.8 1.2M9.8 17.2l2.6-2.2" />
          </svg>
        </div>
      );
    case "asana":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center`}
          style={{ backgroundColor: MANAGED_BRAND_COLORS.asana.plate }}
        >
          <svg
            viewBox="0 0 24 24"
            className={svg}
            fill={MANAGED_BRAND_COLORS.asana.ink}
            aria-hidden="true"
          >
            <circle cx="12" cy="7" r="3.5" />
            <circle cx="7" cy="16.5" r="3.5" />
            <circle cx="17" cy="16.5" r="3.5" />
          </svg>
        </div>
      );
    case "microsoft-365":
      return (
        <div
          className={`grid ${box} shrink-0 place-items-center border border-border/60 bg-favicon-plate`}
        >
          <svg viewBox="0 0 21 21" className={svg} aria-hidden="true">
            <rect x="1" y="1" width="9" height="9" fill={MANAGED_BRAND_COLORS.microsoft.red} />
            <rect x="11" y="1" width="9" height="9" fill={MANAGED_BRAND_COLORS.microsoft.green} />
            <rect x="1" y="11" width="9" height="9" fill={MANAGED_BRAND_COLORS.microsoft.blue} />
            <rect x="11" y="11" width="9" height="9" fill={MANAGED_BRAND_COLORS.microsoft.yellow} />
          </svg>
        </div>
      );
  }
}
