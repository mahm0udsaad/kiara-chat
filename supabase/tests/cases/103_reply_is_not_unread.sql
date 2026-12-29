-- The team's own reply must never make a chat look new again.

\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$
declare
  v_tenant uuid := '2ba8f6c8-aff9-4147-8f13-cdcb732de698';
  v_chat uuid;
begin
  insert into public.conversations (restaurant_id, customer_phone, unread_count)
  values (v_tenant, '+966500009103', 0) returning id into v_chat;

  insert into public.messages (conversation_id, role, content, metadata)
  values (v_chat, 'agent', 'رد الموظفة', '{"source":"app"}');
  perform kiara_test.ok(
    (select unread_count from public.conversations where id = v_chat) = 0,
    'an employee reply leaves the chat read');

  insert into public.messages (conversation_id, role, content)
  values (v_chat, 'customer', 'رسالة العميلة');
  perform kiara_test.ok(
    (select unread_count from public.conversations where id = v_chat) = 0,
    'inserting a message never counts unread; the webhook does');
end $$;
