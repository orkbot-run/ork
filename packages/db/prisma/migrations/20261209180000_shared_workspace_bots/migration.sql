-- SPDX-FileCopyrightText: 2026 Ork contributors
-- SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

ALTER TABLE "messages" ADD COLUMN "senderUserId" TEXT;
CREATE INDEX "messages_senderUserId_idx" ON "messages"("senderUserId");
ALTER TABLE "messages" ADD CONSTRAINT "messages_senderUserId_fkey"
  FOREIGN KEY ("senderUserId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "thread_read_states" (
  "threadId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "unread" BOOLEAN NOT NULL DEFAULT false,
  "lastReadSeq" INTEGER NOT NULL DEFAULT -1,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "thread_read_states_pkey" PRIMARY KEY ("threadId", "userId"),
  CONSTRAINT "thread_read_states_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "thread_read_states_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "thread_read_states_userId_unread_idx" ON "thread_read_states"("userId", "unread");

ALTER TABLE "thread_read_states" ENABLE ROW LEVEL SECURITY;

CREATE POLICY thread_read_states_tenant ON "thread_read_states"
  USING (EXISTS (
    SELECT 1 FROM "threads" t
    WHERE t."id" = "thread_read_states"."threadId"
      AND t."spaceId" = NULLIF(current_setting('app.space_id', true), '')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "threads" t
    WHERE t."id" = "thread_read_states"."threadId"
      AND t."spaceId" = NULLIF(current_setting('app.space_id', true), '')
  ));

CREATE POLICY thread_read_states_system ON "thread_read_states"
  USING ((SELECT public.app_rls_bypass()))
  WITH CHECK ((SELECT public.app_rls_bypass()));

-- Broadcast roster and activity invalidations to all members subscribed to a shared Space.
CREATE FUNCTION public.orkbot_roster_space_owner_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM public.orkbot_roster_signal('roster:user:' || OLD."userId", TG_ARGV[0]);
    PERFORM public.orkbot_roster_signal('roster:space:' || OLD."spaceId", TG_ARGV[0]);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."userId" IS DISTINCT FROM NEW."userId") THEN
    PERFORM public.orkbot_roster_signal('roster:user:' || NEW."userId", TG_ARGV[0]);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."spaceId" IS DISTINCT FROM NEW."spaceId") THEN
    PERFORM public.orkbot_roster_signal('roster:space:' || NEW."spaceId", TG_ARGV[0]);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS roster_bot_change ON public.bots;
CREATE TRIGGER roster_bot_change AFTER INSERT OR DELETE OR UPDATE OF
  "userId", "spaceId", name, description, instructions, color, "avatarSet", "avatarSeed",
  "replyMode", "notifyOnFinish", pinned, position, "sectionId", "archivedAt", "parentBotId",
  "computerId", "computerSwitching", "voiceId", "autoSpeak", "modelProvider", "modelId",
  "modelConnectionId", "thinkingLevel"
  ON public.bots
  FOR EACH ROW EXECUTE FUNCTION public.orkbot_roster_space_owner_change('roster');

DROP TRIGGER IF EXISTS roster_group_change ON public.chat_groups;
CREATE TRIGGER roster_group_change AFTER INSERT OR DELETE OR UPDATE OF
  "userId", "spaceId", name, pinned, "sectionId", "archivedAt" ON public.chat_groups
  FOR EACH ROW EXECUTE FUNCTION public.orkbot_roster_space_owner_change('roster');

DROP TRIGGER IF EXISTS roster_section_change ON public.bot_sections;
CREATE TRIGGER roster_section_change AFTER INSERT OR UPDATE OR DELETE ON public.bot_sections
  FOR EACH ROW EXECUTE FUNCTION public.orkbot_roster_space_owner_change('roster');

DROP TRIGGER IF EXISTS roster_thread_activity ON public.threads;
CREATE TRIGGER roster_thread_activity
  AFTER UPDATE OF "nextMessageSeq", unread, "lastReadSeq" ON public.threads
  FOR EACH ROW WHEN (
    NEW."parentThreadId" IS NULL AND
    ROW(OLD."nextMessageSeq", OLD.unread, OLD."lastReadSeq")
      IS DISTINCT FROM ROW(NEW."nextMessageSeq", NEW.unread, NEW."lastReadSeq")
  )
  EXECUTE FUNCTION public.orkbot_roster_space_owner_change('activity');

CREATE OR REPLACE FUNCTION public.orkbot_roster_run_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.orkbot_roster_signal('roster:user:' || t."userId", 'activity'),
          public.orkbot_roster_signal('roster:space:' || t."spaceId", 'activity')
  FROM public.threads AS t
  WHERE t.id = NEW."threadId" AND t."parentThreadId" IS NULL;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.orkbot_roster_group_member_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.orkbot_roster_signal('roster:user:' || g."userId", 'roster'),
          public.orkbot_roster_signal('roster:space:' || g."spaceId", 'roster')
  FROM public.chat_groups AS g
  WHERE g.id = CASE WHEN TG_OP = 'DELETE' THEN OLD."groupId" ELSE NEW."groupId" END;
  RETURN NULL;
END;
$$;

CREATE TRIGGER roster_thread_read_state_change
  AFTER INSERT OR UPDATE OR DELETE ON public.thread_read_states
  FOR EACH ROW EXECUTE FUNCTION public.orkbot_roster_owner_change('activity');
