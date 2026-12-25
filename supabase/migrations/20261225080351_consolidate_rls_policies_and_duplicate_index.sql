-- Consolidate equivalent permissive RLS policies without changing the
-- effective authorization predicates, and remove one identical username index.
--
-- PostgreSQL combines PERMISSIVE policies for a role/command with OR. Each
-- merged predicate below preserves the original OR semantics exactly.

BEGIN;

DROP POLICY IF EXISTS "group admins can add members" ON public.group_chat_members;
DROP POLICY IF EXISTS "group creators can add members" ON public.group_chat_members;
CREATE POLICY "group admins can add members"
  ON public.group_chat_members
  FOR INSERT
  TO authenticated
  WITH CHECK (
    private.is_group_chat_admin(group_id)
    OR EXISTS (
      SELECT 1
      FROM public.group_conversations AS g
      WHERE g.id = group_chat_members.group_id
        AND g.created_by = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "Users can create follow notifications" ON public.notifications;
DROP POLICY IF EXISTS "Users can create group mention notifications" ON public.notifications;
CREATE POLICY "Users can create follow notifications"
  ON public.notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      (SELECT auth.uid()) = actor_id
      AND actor_id <> recipient_id
      AND type = ANY (ARRAY['follow'::text, 'follow_back'::text])
    )
    OR
    (
      type = 'mention'::text
      AND actor_id = (SELECT auth.uid())
      AND recipient_id <> actor_id
      AND group_id IS NOT NULL
      AND message_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.group_chat_mentions AS gm
        JOIN public.group_chat_messages AS m
          ON m.id = gm.message_id
        WHERE gm.message_id = notifications.message_id
          AND gm.group_id = notifications.group_id
          AND gm.mentioned_user_id = notifications.recipient_id
          AND m.sender_id = (SELECT auth.uid())
          AND m.group_id = notifications.group_id
      )
    )
  );

DROP POLICY IF EXISTS "Portal admins can delete any SNS reply" ON public.post_replies;
DROP POLICY IF EXISTS "Users can delete their own replies" ON public.post_replies;
CREATE POLICY "Users can delete their own replies"
  ON public.post_replies
  FOR DELETE
  TO authenticated
  USING (
    (SELECT private.is_portal_admin())
    OR (SELECT auth.uid()) = user_id
  );

DROP POLICY IF EXISTS "Portal admins can delete any SNS post" ON public.posts;
DROP POLICY IF EXISTS "Users can delete their own posts" ON public.posts;
CREATE POLICY "Users can delete their own posts"
  ON public.posts
  FOR DELETE
  TO authenticated
  USING (
    (SELECT private.is_portal_admin())
    OR (SELECT auth.uid()) = user_id
  );

-- Both indexes enforce the same case-insensitive username uniqueness rule.
-- Keep profiles_username_lower_unique and remove only the identical duplicate.
DROP INDEX IF EXISTS public.profiles_username_lower_unique_idx;

COMMIT;
