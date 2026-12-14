-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

CREATE OR REPLACE FUNCTION public.app_space_is_shared_for(target_space_id text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.spaces s
    JOIN public.central_workspace_bindings b
      ON (b."spaceId" = s.id OR (b.id = s."admissionWorkspaceId" AND b."localOrganizationId" = s."organizationId"))
    WHERE s.id = target_space_id
      AND b."organizationType" = 'shared'
  )
$$;

DROP POLICY IF EXISTS meeting_sessions_tenant ON "meeting_sessions";
CREATE POLICY meeting_sessions_tenant ON "meeting_sessions"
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

CREATE OR REPLACE FUNCTION pin_run_reply_mode() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  selected_mode text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW."replyMode" := OLD."replyMode";
  ELSIF NEW."retryOfRunId" IS NOT NULL THEN
    SELECT "replyMode" INTO selected_mode FROM public.runs
      WHERE id = NEW."retryOfRunId" AND "spaceId" = NEW."spaceId"
        AND ("userId" = NEW."userId" OR public.app_space_is_shared_for(NEW."spaceId"))
        AND "botId" = NEW."botId" AND "threadId" = NEW."threadId";
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Retry source is unavailable' USING ERRCODE = '23514';
    END IF;
    NEW."replyMode" := selected_mode;
  ELSE
    SELECT "replyMode" INTO selected_mode FROM public.bots
      WHERE id = NEW."botId" AND "spaceId" = NEW."spaceId"
        AND ("userId" = NEW."userId" OR public.app_space_is_shared_for(NEW."spaceId"));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bot is unavailable' USING ERRCODE = '23514';
    END IF;
    NEW."replyMode" := selected_mode;
  END IF;
  IF NEW."replyMode" = 'explicit' THEN
    NEW."requiredReaderVersion" := GREATEST(NEW."requiredReaderVersion", 2);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION guard_run_reader_protocol() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  parent_version integer;
  reader_text text;
  reader_version integer := 0;
BEGIN
  IF TG_OP = 'INSERT' OR NEW."retryOfRunId" IS DISTINCT FROM OLD."retryOfRunId" THEN
    IF NEW."retryOfRunId" IS NOT NULL THEN
      SELECT "requiredReaderVersion" INTO parent_version FROM public.runs
      WHERE id = NEW."retryOfRunId" AND "spaceId" = NEW."spaceId"
        AND ("userId" = NEW."userId" OR public.app_space_is_shared_for(NEW."spaceId"))
        AND "botId" = NEW."botId" AND "threadId" = NEW."threadId";
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Retry source is unavailable' USING ERRCODE = '23514';
      END IF;
      NEW."requiredReaderVersion" := GREATEST(NEW."requiredReaderVersion", parent_version);
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW."requiredReaderVersion" := GREATEST(OLD."requiredReaderVersion", NEW."requiredReaderVersion");
    -- Include expired leased->leased reclaims, but leave heartbeat/finalization alone.
    IF NEW.status IN ('leased', 'running') AND (
      OLD.status NOT IN ('leased', 'running') OR
      NEW."leaseOwner" IS DISTINCT FROM OLD."leaseOwner" OR
      NEW."leaseFence" IS DISTINCT FROM OLD."leaseFence"
    ) THEN
      reader_text := current_setting('app.run_reader_version', true);
      IF reader_text ~ '^[0-9]{1,9}$' THEN reader_version := reader_text::integer; END IF;
      IF NEW."requiredReaderVersion" > reader_version THEN RETURN NULL; END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
