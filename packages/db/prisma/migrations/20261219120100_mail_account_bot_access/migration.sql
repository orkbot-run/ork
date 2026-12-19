-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

ALTER TABLE "mail_accounts" ADD COLUMN "allBots" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "bot_mail_accounts" (
  "id" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "botId" TEXT NOT NULL,
  "mailAccountId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "bot_mail_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "bot_mail_accounts_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bot_mail_accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bot_mail_accounts_botId_fkey" FOREIGN KEY ("botId") REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "bot_mail_accounts_mailAccountId_fkey" FOREIGN KEY ("mailAccountId") REFERENCES "mail_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "bot_mail_accounts_botId_mailAccountId_key" ON "bot_mail_accounts"("botId", "mailAccountId");
CREATE INDEX "bot_mail_accounts_spaceId_userId_botId_idx" ON "bot_mail_accounts"("spaceId", "userId", "botId");
CREATE INDEX "bot_mail_accounts_mailAccountId_idx" ON "bot_mail_accounts"("mailAccountId");

ALTER TABLE "bot_mail_accounts" ENABLE ROW LEVEL SECURITY;

CREATE POLICY bot_mail_accounts_tenant ON "bot_mail_accounts"
  USING (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND (
      "userId" = NULLIF(current_setting('app.user_id', true), '')
      OR (SELECT public.app_space_is_shared())
    )
  )
  WITH CHECK (
    "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    AND (
      "userId" = NULLIF(current_setting('app.user_id', true), '')
      OR (SELECT public.app_space_is_shared())
    )
  );

CREATE POLICY bot_mail_accounts_system ON "bot_mail_accounts"
  USING ((SELECT public.app_rls_bypass()))
  WITH CHECK ((SELECT public.app_rls_bypass()));
