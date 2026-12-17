-- Two specialists share the outbound car, then return with different drivers.
-- The outbound driver's round-trip fare must stay whole and the extra return
-- driver receives one return-leg fare.

\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into public.driver_orders (
  id, restaurant_id, conversation_id, specialist_id, second_specialist_id,
  driver_id, arrival_at, customer_location, customer_phone, duration_minutes,
  trip_type, district_id
) values (
  'e0000000-0000-0000-0000-000000000049',
  '2ba8f6c8-aff9-4147-8f13-cdcb732de698',
  'd0000000-0000-0000-0000-000000000001',
  'b0000000-0000-0000-0000-000000000001',
  'b0000000-0000-0000-0000-000000000002',
  'c0000000-0000-0000-0000-000000000001',
  now() + interval '9 hours', 'حي الفهد، شارع ٢', '+966555000001',
  60, 'round_trip', 'd1000000-0000-0000-0000-000000000001'
);

do $$
declare
  tenant uuid := '2ba8f6c8-aff9-4147-8f13-cdcb732de698';
  v_order uuid := 'e0000000-0000-0000-0000-000000000049';
  admin_user uuid := '11111111-1111-1111-1111-111111111111';
  admin_tm uuid := 'a0000000-0000-0000-0000-000000000001';
  v_row public.driver_orders%rowtype;
begin
  select * into v_row from public.driver_orders where id = v_order;
  perform public.kiara_command_update_driver_order(
    tenant, v_order, v_row.version, gen_random_uuid(), admin_user, admin_tm, 'admin',
    jsonb_build_object(
      'secondReturnDriverId', 'c0000000-0000-0000-0000-000000000002'
    )
  );
  select * into v_row from public.driver_orders where id = v_order;

  perform kiara_test.ok(
    v_row.trip_type = 'round_trip'
      and v_row.driver_id = 'c0000000-0000-0000-0000-000000000001'
      and v_row.second_return_driver_id = 'c0000000-0000-0000-0000-000000000002',
    'the first specialist remains with the outbound driver while the second splits'
  );
  perform kiara_test.ok(
    v_row.price = 25 and v_row.second_return_price = 12.5,
    'the outbound driver keeps a round-trip fare and the second driver gets a return leg'
  );

  perform public.kiara_command_update_driver_order(
    tenant, v_order, v_row.version, gen_random_uuid(), admin_user, admin_tm, 'admin',
    jsonb_build_object('secondReturnDriverId', null)
  );
  select * into v_row from public.driver_orders where id = v_order;
  perform kiara_test.ok(
    v_row.second_return_driver_id is null and v_row.second_return_price is null,
    'putting both specialists back in one car removes the extra return fare'
  );
end
$$;
