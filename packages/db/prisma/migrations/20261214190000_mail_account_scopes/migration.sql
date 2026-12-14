-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

ALTER TABLE "mail_accounts" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'personal';
ALTER TABLE "mail_accounts"
  ADD CONSTRAINT "mail_accounts_scope_check" CHECK ("scope" IN ('personal', 'organization'));

DROP INDEX IF EXISTS "mail_accounts_spaceId_userId_email_key";
CREATE UNIQUE INDEX "mail_accounts_personal_unique_idx"
  ON "mail_accounts"("spaceId", "userId", "email")
  WHERE "scope" = 'personal';
CREATE UNIQUE INDEX "mail_accounts_organization_unique_idx"
  ON "mail_accounts"("spaceId", "email")
  WHERE "scope" = 'organization';
CREATE INDEX "mail_accounts_spaceId_scope_idx" ON "mail_accounts"("spaceId", "scope");

DROP POLICY IF EXISTS mail_accounts_tenant ON "mail_accounts";
CREATE POLICY mail_accounts_tenant ON "mail_accounts"
  USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND (
      "userId" = NULLIF(current_setting('app.user_id', true), '')
      OR ("scope" = 'organization' AND (SELECT public.app_space_is_shared()))
    )
  )
  WITH CHECK (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND (
      "userId" = NULLIF(current_setting('app.user_id', true), '')
      OR ("scope" = 'organization' AND (SELECT public.app_space_is_shared()))
    )
  );

ALTER TABLE "mail_mcp_tokens" ADD COLUMN "scope" TEXT NOT NULL DEFAULT 'personal';
ALTER TABLE "mail_mcp_tokens"
  ADD CONSTRAINT "mail_mcp_tokens_scope_check" CHECK ("scope" IN ('personal', 'organization'));
CREATE INDEX "mail_mcp_tokens_spaceId_scope_idx" ON "mail_mcp_tokens"("spaceId", "scope");

DROP POLICY IF EXISTS mail_mcp_tokens_tenant ON "mail_mcp_tokens";
CREATE POLICY mail_mcp_tokens_tenant ON "mail_mcp_tokens"
  USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND (
      "userId" = NULLIF(current_setting('app.user_id', true), '')
      OR ("scope" = 'organization' AND (SELECT public.app_space_is_shared()))
    )
  )
  WITH CHECK (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND (
      "userId" = NULLIF(current_setting('app.user_id', true), '')
      OR ("scope" = 'organization' AND (SELECT public.app_space_is_shared()))
    )
  );
