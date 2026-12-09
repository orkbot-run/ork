// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0

import { ORPCError } from "@orpc/server";
import type { RouterContext } from "#modules/platform/routes/context";
import { requireWorkspaceAdmin } from "#modules/platform/routes/shared";
import {
  getPage,
  listPages,
  PageListCursorError,
  PageShareConflictError,
  pinPage,
  removePage,
  renamePage,
  setPageVisibility,
} from "../pages.js";

export function pagesRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const pageDeps = () => ({
    prisma: deps.prisma,
    secrets: deps.secrets,
    webOrigin: deps.env.webOrigin,
  });
  return {
    pages: {
      list: authed.pages.list.handler(async ({ context, input }) => {
        try {
          return await listPages(deps.prisma, context.actor, input);
        } catch (error) {
          if (error instanceof PageListCursorError) {
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          }
          throw error;
        }
      }),
      get: authed.pages.get.handler(({ context, input }) =>
        getPage(pageDeps(), context.actor, input),
      ),
      rename: authed.pages.rename.handler(({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return renamePage(deps.prisma, context.actor, input.pageId, input.title);
      }),
      setVisibility: authed.pages.setVisibility.handler(async ({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        try {
          return await setPageVisibility(
            pageDeps(),
            context.actor,
            input,
            context.signal ?? new AbortController().signal,
          );
        } catch (error) {
          if (error instanceof PageShareConflictError) {
            throw new ORPCError("CONFLICT", { message: error.message });
          }
          throw error;
        }
      }),
      pin: authed.pages.pin.handler(({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return pinPage(deps.prisma, context.actor, input.pageId, input.pinned);
      }),
      remove: authed.pages.remove.handler(({ context, input }) => {
        requireWorkspaceAdmin(context.actor);
        return removePage(pageDeps(), context.actor, input.pageId);
      }),
    },
  };
}
