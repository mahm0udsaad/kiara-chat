-- A second specialist joins a sent visit through the ordinary edit command:
-- same order, same driver trip, audited and versioned like any other edit.

\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into public.driver_orders (
  id, restaurant_id, conversation_id, specialist_id, driver_id,
  arrival_at, customer_location, customer_phone, duration_minutes, trip_type
) values (
  'e0000000-0000-0000-0000-0000000000a7',
  '2ba8f6c8-aff9-4147-8f13-cdcb732de698',
  'd0000000-0000-0000-0000-000000000001',
  'b0000000-0000-0000-0000-000000000001',
  'c0000000-0000-0000-0000-000000000001',
  now() + interval '5 hours', 'حي الملقا، الرياض', '+966555000001',
  90, 'round_trip'
);

do $$
declare
  tenant uuid := '2ba8f6c8-aff9-4147-8f13-cdcb732de698';
  v_order uuid := 'e0000000-0000-0000-0000-0000000000a7';
  owner_user uuid := '11111111-1111-1111-1111-111111111111';
  agent_user uuid := '22222222-2222-2222-2222-222222222222';
  agent_member uuid := 'a0000000-0000-0000-0000-000000000002';
  amal uuid := 'b0000000-0000-0000-0000-000000000001';
  sara uuid := 'b0000000-0000-0000-0000-000000000002';
  ver bigint;
begin
  select version into ver from public.driver_orders where id = v_order;

  perform kiara_test.raises(
    format($q$select public.kiara_command_update_driver_order(
      %L,%L,%s,gen_random_uuid(),%L,%L,'agent',
      jsonb_build_object('secondSpecialistId', %L))$q$,
      tenant, v_order, ver, agent_user, agent_member, amal),
    'SPECIALISTS_MUST_DIFFER',
    'the second specialist cannot be the first one'
  );

  perform kiara_test.raises(
    format($q$select public.kiara_command_update_driver_order(
      %L,%L,%s,gen_random_uuid(),%L,%L,'agent',
      jsonb_build_object('secondSpecialistId', %L))$q$,
      tenant, v_order, ver, agent_user, agent_member, gen_random_uuid()),
    'SECOND_SPECIALIST_NOT_AVAILABLE',
    'an unknown second specialist is refused'
  );

  -- Any employee may add her; the driver and the trip stay as they were.
  perform public.kiara_command_update_driver_order(
    tenant, v_order, ver, gen_random_uuid(), agent_user, agent_member, 'agent',
    jsonb_build_object('secondSpecialistId', sara));
  perform kiara_test.ok(
    (select second_specialist_id = sara
        and specialist_id = amal
        and driver_id = 'c0000000-0000-0000-0000-000000000001'
        and version = ver + 1
      from public.driver_orders where id = v_order),
    'the second specialist joins the same order and trip'
  );
  perform kiara_test.ok(
    (select count(*) = 1 from public.driver_orders
      where conversation_id = 'd0000000-0000-0000-0000-000000000001'
        and id = v_order),
    'no second order is created'
  );
  perform kiara_test.ok(
    exists (
      select 1 from public.operation_events
      where aggregate_id = v_order
        and event_type = 'order.updated'
        and payload->'patch' ? 'secondSpecialistId'
    ),
    'adding her is audited'
  );

  select version into ver from public.driver_orders where id = v_order;
  perform kiara_test.raises(
    format($q$select public.kiara_command_update_driver_order(
      %L,%L,%s,gen_random_uuid(),%L,%L,'agent',
      jsonb_build_object('specialistId', %L))$q$,
      tenant, v_order, ver, agent_user, agent_member, sara),
    'SPECIALISTS_MUST_DIFFER',
    'the first specialist cannot become the second one'
  );
  perform kiara_test.raises(
    format($q$select public.kiara_command_update_driver_order(
      %L,%L,%s,gen_random_uuid(),%L,%L,'agent',
      jsonb_build_object('specialistId', null))$q$,
      tenant, v_order, ver, agent_user, agent_member),
    'SECOND_SPECIALIST_NEEDS_PRIMARY',
    'the first specialist cannot be cleared while a second remains'
  );

  -- Swapping both in one edit is checked on the values the row ends with.
  perform public.kiara_command_update_driver_order(
    tenant, v_order, ver, gen_random_uuid(), owner_user, null, 'admin',
    jsonb_build_object('specialistId', sara, 'secondSpecialistId', amal));
  perform kiara_test.ok(
    (select specialist_id = sara and second_specialist_id = amal
      from public.driver_orders where id = v_order),
    'the two can swap places in one edit'
  );

  select version into ver from public.driver_orders where id = v_order;
  perform public.kiara_command_update_driver_order(
    tenant, v_order, ver, gen_random_uuid(), agent_user, agent_member, 'agent',
    jsonb_build_object('secondSpecialistId', ''));
  perform kiara_test.ok(
    (select second_specialist_id is null and specialist_id = sara
      from public.driver_orders where id = v_order),
    'removing the second specialist leaves the first'
  );
end $$;
