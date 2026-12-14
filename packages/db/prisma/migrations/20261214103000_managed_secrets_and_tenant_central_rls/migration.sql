-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

-- Allow account-scoped voice secrets and managed personal-workspace model secrets on managed servers.
ALTER POLICY secrets_central_resource ON "secrets"
  USING ((SELECT public.app_rls_bypass()) OR NOT (SELECT public.app_central_scope_is_managed())
    OR "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    OR ("spaceId" IS NULL AND "userId" = NULLIF(current_setting('app.user_id', true), '')
      AND ("kind" = 'voice' OR ("kind" = 'model' AND (SELECT public.app_personal_vault_allowed())))))
  WITH CHECK ((SELECT public.app_rls_bypass()) OR NOT (SELECT public.app_central_scope_is_managed())
    OR "spaceId" = NULLIF(current_setting('app.space_id', true), '')
    OR ("spaceId" IS NULL AND "userId" = NULLIF(current_setting('app.user_id', true), '')
      AND ("kind" = 'voice' OR ("kind" = 'model' AND (SELECT public.app_personal_vault_allowed())))));

-- Attach central workspace authority and workspace-resource restrictions to newer tenant tables.
DO $$
DECLARE resource text;
BEGIN
  FOREACH resource IN ARRAY ARRAY['meeting_sessions', 'meeting_daily_usage', 'mail_accounts', 'mail_mcp_tokens', 'thread_read_states'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', resource || '_central_authority', resource);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE USING ((SELECT public.app_central_workspace_access())) WITH CHECK ((SELECT public.app_central_workspace_access()))',
      resource || '_central_authority',
      resource
    );
  END LOOP;
  FOREACH resource IN ARRAY ARRAY['meeting_sessions', 'meeting_daily_usage', 'mail_accounts', 'mail_mcp_tokens'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', resource || '_central_resource', resource);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE USING ((SELECT public.app_rls_bypass()) OR NOT (SELECT public.app_central_scope_is_managed()) OR "spaceId" = NULLIF(current_setting(''app.space_id'', true), '''')) WITH CHECK ((SELECT public.app_rls_bypass()) OR NOT (SELECT public.app_central_scope_is_managed()) OR "spaceId" = NULLIF(current_setting(''app.space_id'', true), ''''))',
      resource || '_central_resource',
      resource
    );
  END LOOP;
END $$;
