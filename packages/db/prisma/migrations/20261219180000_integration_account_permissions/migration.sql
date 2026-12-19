-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

ALTER TABLE "mcp_servers"
  ADD COLUMN "permissionMode" TEXT NOT NULL DEFAULT 'everything',
  ADD COLUMN "allowedTools" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "mail_accounts"
  ADD COLUMN "permissionMode" TEXT NOT NULL DEFAULT 'everything',
  ADD COLUMN "allowedTools" JSONB NOT NULL DEFAULT '[]'::jsonb;
