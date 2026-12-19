-- «لقد ركبت مع السواق»: the specialist's tap once the return driver has her.
--
-- Invariants proven here:
--   * it exists only where somebody takes her home, and only after the service;
--   * each specialist stamps her own ride, even with different return drivers;
--   * the driver's closing step, the version and the reminder clock do not move,
--     in either order of the two taps;
--   * a forgotten tap is refused after 180 minutes instead of stored as a wait.

\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into auth.users (id, email) values
  ('55555555-5555-4555-8555-5555555555b2', 'second-specialist@kiara.test');
insert into public.field_staff_accounts (
  id, restaurant_id, auth_user_id, role, driver_id, specialist_id
) values (
  'f0000000-0000-0000-0000-0000000000b2', '2ba8f6c8-aff9-4147-8f13-cdcb732de698',
  '55555555-5555-4555-8555-5555555555b2', 'specialist',
  null, 'b0000000-0000-0000-0000-000000000002'
);

insert into public.driver_orders (
  id, restaurant_id, conversation_id, specialist_id, second_specialist_id,
  driver_id, second_return_driver_id, arrival_at, customer_location,
  customer_phone, duration_minutes, trip_type
) values
  -- Both went with Khaled; Amal returns with him, Sara with Majed.
  ('e0000000-0000-0000-0000-0000000000b1', '2ba8f6c8-aff9-4147-8f13-cdcb732de698',
   'd0000000-0000-0000-0000-000000000001',
   'b0000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002',
   'c0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000002',
   now() + interval '20 hours', 'حي الفهد', '+966555000001', 60, 'round_trip'),
  -- One way, nobody brings her back.
  ('e0000000-0000-0000-0000-0000000000b2', '2ba8f6c8-aff9-4147-8f13-cdcb732de698',
   'd0000000-0000-0000-0000-000000000001',
   'b0000000-0000-0000-0000-000000000001', null,
   'c0000000-0000-0000-0000-000000000001', null,
   now() + interval '24 hours', 'حي الفهد', '+966555000001', 60, 'one_way'),
  -- A plain round trip whose tap is forgotten.
  ('e0000000-0000-0000-0000-0000000000b3', '2ba8f6c8-aff9-4147-8f13-cdcb732de698',
   'd0000000-0000-0000-0000-000000000001',
   'b0000000-0000-0000-0000-000000000001', null,
   'c0000000-0000-0000-0000-000000000001', null,
   now() + interval '28 hours', 'حي الفهد', '+966555000001', 60, 'round_trip');

insert into public.field_order_progress (
  order_id, restaurant_id, driver_confirmed_at, driver_arrived_at,
  specialist_pickup_at, driver_client_arrived_at, service_started_at,
  completed_at, last_activity_at, version
)
select id, restaurant_id, now() - interval '3 hours', now() - interval '3 hours',
  now() - interval '3 hours', now() - interval '3 hours', now() - interval '2 hours',
  case id when 'e0000000-0000-0000-0000-0000000000b1' then null
    else now() - interval '25 minutes' end,
  now() - interval '25 minutes', 6
from public.driver_orders
where id::text like 'e0000000-0000-0000-0000-0000000000b_';

do $$
declare
  tenant uuid := '2ba8f6c8-aff9-4147-8f13-cdcb732de698';
  split uuid := 'e0000000-0000-0000-0000-0000000000b1';
  one_way uuid := 'e0000000-0000-0000-0000-0000000000b2';
  forgotten uuid := 'e0000000-0000-0000-0000-0000000000b3';
  amal uuid := 'b0000000-0000-0000-0000-000000000001';
  amal_user uuid := '55555555-5555-5555-5555-555555555555';
  amal_acct uuid := 'f0000000-0000-0000-0000-000000000002';
  sara uuid := 'b0000000-0000-0000-0000-000000000002';
  sara_user uuid := '55555555-5555-4555-8555-5555555555b2';
  sara_acct uuid := 'f0000000-0000-0000-0000-0000000000b2';
  khaled uuid := 'c0000000-0000-0000-0000-000000000001';
  khaled_user uuid := '44444444-4444-4444-4444-444444444444';
  khaled_acct uuid := 'f0000000-0000-0000-0000-000000000001';
  key uuid := gen_random_uuid();
  v_before public.field_order_progress%rowtype;
  v_after public.field_order_progress%rowtype;
  v_result jsonb;
begin
  perform kiara_test.raises(
    format('select public.kiara_command_confirm_return_pickup(%L,%L,gen_random_uuid(),%L,%L,%L)',
      tenant, split, amal_user, amal_acct, amal),
    'FIELD_ACTION_OUT_OF_SEQUENCE',
    'she cannot be on her way home before the service is finished'
  );

  update public.field_order_progress
  set completed_at = now() - interval '25 minutes' where order_id = split;
  select * into v_before from public.field_order_progress where order_id = split;

  perform kiara_test.raises(
    format('select public.kiara_command_confirm_return_pickup(%L,%L,gen_random_uuid(),%L,%L,%L)',
      tenant, split, khaled_user, khaled_acct, khaled),
    'FIELD_ACCOUNT_FORBIDDEN',
    'a driver cannot make the tap for her'
  );

  v_result := public.kiara_command_confirm_return_pickup(
    tenant, split, key, amal_user, amal_acct, amal);
  select * into v_after from public.field_order_progress where order_id = split;
  perform kiara_test.ok(
    v_after.specialist_return_pickup_at is not null
      and v_after.second_specialist_return_pickup_at is null,
    'the first specialist stamps only her own ride'
  );
  perform kiara_test.ok(
    v_after.version = v_before.version
      and v_after.last_activity_at = v_before.last_activity_at
      and v_after.last_reminder_at is not distinct from v_before.last_reminder_at
      and v_after.driver_returned_at is null,
    'the driver''s version, reminder clock and closing step are left alone'
  );
  perform kiara_test.ok(
    (select payload->>'returnDriverId' = khaled::text from public.operation_events
      where idempotency_key = key and event_type = 'field.confirm_return_pickup'),
    'the event names the driver who took her home'
  );
  perform kiara_test.ok(
    (public.kiara_command_confirm_return_pickup(
      tenant, split, key, amal_user, amal_acct, amal)->>'replayed')::boolean,
    'a retry of the same tap replays instead of failing'
  );
  perform kiara_test.raises(
    format('select public.kiara_command_confirm_return_pickup(%L,%L,gen_random_uuid(),%L,%L,%L)',
      tenant, split, amal_user, amal_acct, amal),
    'FIELD_ACTION_OUT_OF_SEQUENCE',
    'a second tap cannot move the time'
  );

  -- The driver closes with the version his screen loaded before her tap.
  perform public.kiara_command_field_order_step(
    tenant, split, v_before.version, gen_random_uuid(), khaled_user, khaled_acct,
    'driver', khaled, 'driver_return', null);
  perform kiara_test.ok(
    (select driver_returned_at is not null from public.field_order_progress where order_id = split),
    'her tap does not make the driver''s screen stale'
  );

  -- Drivers often close the moment the service ends; Sara is still waiting.
  perform public.kiara_command_confirm_return_pickup(
    tenant, split, gen_random_uuid(), sara_user, sara_acct, sara);
  perform kiara_test.ok(
    (select second_specialist_return_pickup_at is not null
      from public.field_order_progress where order_id = split)
      and (select payload->>'returnDriverId' = 'c0000000-0000-0000-0000-000000000002'
        from public.operation_events
        where aggregate_id = split and event_type = 'field.confirm_return_pickup'
          and actor_field_staff_account_id = sara_acct),
    'the second specialist still records her own driver after the first has closed'
  );

  perform kiara_test.raises(
    format('select public.kiara_command_confirm_return_pickup(%L,%L,gen_random_uuid(),%L,%L,%L)',
      tenant, one_way, amal_user, amal_acct, amal),
    'FIELD_ACTION_OUT_OF_SEQUENCE',
    'a one-way visit with no return driver has no such step'
  );
  perform kiara_test.raises(
    format('select public.kiara_command_confirm_return_pickup(%L,%L,gen_random_uuid(),%L,%L,%L)',
      tenant, one_way, sara_user, sara_acct, sara),
    'FIELD_ORDER_FORBIDDEN',
    'a specialist cannot tap on someone else''s visit'
  );

  update public.field_order_progress
  set completed_at = now() - interval '181 minutes' where order_id = forgotten;
  perform kiara_test.raises(
    format('select public.kiara_command_confirm_return_pickup(%L,%L,gen_random_uuid(),%L,%L,%L)',
      tenant, forgotten, amal_user, amal_acct, amal),
    'FIELD_ACTION_OUT_OF_SEQUENCE',
    'a forgotten tap is not recorded hours later as a wait'
  );
end
$$;
