-- Unread is counted once, by the app.
--
-- The platform dump brought a trigger that raises unread_count for every
-- customer message and for every agent message without
-- metadata.sent_by_team_member_id. Every inbound webhook already counts through
-- bumpConversationActivity, so customer messages counted twice, and because
-- Kiara attributes replies through the sender_team_member_id column, the team's
-- own replies counted as unread too. It would also mark as unread the late
-- redeliveries the Meta webhook now files as already answered.
drop trigger if exists increment_unread_on_visible_message on public.messages;

-- Clear the chats already stuck: a person replied, the reply did not fail, and
-- the customer has written nothing since. A bot or welcome message is not an
-- answer, so those chats stay unread.
update public.conversations c
   set unread_count = 0
 where c.unread_count > 0
   and exists (
     select 1
       from public.messages r
      where r.conversation_id = c.id
        and r.role = 'agent'
        and (
          r.sender_team_member_id is not null
          or r.metadata ->> 'source' in ('app', 'whatsapp_app')
        )
        and coalesce(r.delivery_status, '') not in ('failed', 'undelivered')
        and not exists (
          select 1
            from public.messages i
           where i.conversation_id = c.id
             and i.role = 'customer'
             and i.created_at >= r.created_at
        )
   );

-- On 28 December 2026 Meta redelivered the morning's messages for hours, and
-- each one moved its chat's activity to the delivery time, after the reply that
-- had answered it. Put those chats back on the real message times.
update public.conversations c
   set last_inbound_at = t.last_customer,
       last_message_at = t.last_any
  from (
    select conversation_id,
           max(created_at) filter (where role = 'customer') as last_customer,
           max(created_at) as last_any
      from public.messages
     group by conversation_id
  ) t
 where t.conversation_id = c.id
   and c.last_inbound_at >= '2026-12-28T00:00:00Z'
   and c.last_inbound_at > t.last_customer + interval '10 minutes';
