-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

CREATE OR REPLACE FUNCTION public.app_space_is_shared() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.spaces s
    JOIN public.central_workspace_bindings b
      ON (b."spaceId" = s.id OR (b.id = s."admissionWorkspaceId" AND b."localOrganizationId" = s."organizationId"))
    WHERE s.id = NULLIF(current_setting('app.space_id', true), '')
      AND b."organizationType" = 'shared'
  )
$$;

DROP POLICY IF EXISTS pages_tenant ON "pages";
CREATE POLICY pages_tenant ON "pages"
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

DROP POLICY IF EXISTS page_versions_tenant ON "page_versions";
CREATE POLICY page_versions_tenant ON "page_versions"
  USING (EXISTS (
    SELECT 1 FROM "pages" p
    WHERE p."id" = "page_versions"."pageId"
      AND p."spaceId" = NULLIF(current_setting('app.space_id', true), '')
      AND (
        p."userId" = NULLIF(current_setting('app.user_id', true), '')
        OR (SELECT public.app_space_is_shared())
      )
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "pages" p
    WHERE p."id" = "page_versions"."pageId"
      AND p."spaceId" = NULLIF(current_setting('app.space_id', true), '')
      AND (
        p."userId" = NULLIF(current_setting('app.user_id', true), '')
        OR (SELECT public.app_space_is_shared())
      )
  ));
