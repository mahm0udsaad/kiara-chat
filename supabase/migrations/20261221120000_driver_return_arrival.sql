-- «رجعت للأخصائية»: the return driver's tap when he is back at the customer's
-- door to take the specialist home. Paired with her «ركبت مع السائق للرجوع»
-- (specialist_return_pickup_at) it splits her wait in two: a tap before the
-- end of the service means he was there first and any wait was not his.
--
-- Offered from the start of the service, so a driver who waits outside can say
-- so early. Outside the step chain for the same reasons as her tap (see
-- 20261219150000_specialist_return_pickup.sql): its own command, no version
-- check or bump, nothing waits for it, and «إنهاء الرحلة والعودة» never needs it.
--
-- One stamp per specialist, set by whoever takes HER home. A driver who takes
-- both stamps both with one tap.
alter table public.field_order_progress
  add column if not exists driver_return_arrived_at timestamptz,
  add column if not exists second_driver_return_arrived_at timestamptz;

alter table public.field_order_progress
  drop constraint if exists field_order_progress_return_arrival_check;
alter table public.field_order_progress
  add constraint field_order_progress_return_arrival_check check (
    (driver_return_arrived_at is null and second_driver_return_arrived_at is null)
    or service_started_at is not null
  );

create or replace function public.kiara_command_driver_return_arrived(
  p_restaurant_id uuid,
  p_order_id uuid,
  p_idempotency_key uuid,
  p_actor_user_id uuid,
  p_field_staff_account_id uuid,
  p_driver_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_order public.driver_orders%rowtype;
  v_progress public.field_order_progress%rowtype;
  v_existing public.command_receipts%rowtype;
  v_response jsonb;
  v_first_driver uuid;
  v_second_driver uuid;
  v_first boolean;
  v_second boolean;
begin
  if not exists (
    select 1
    from public.field_staff_accounts a
    where a.id = p_field_staff_account_id
      and a.auth_user_id = p_actor_user_id
      and a.restaurant_id = p_restaurant_id
      and a.role = 'driver'
      and a.driver_id = p_driver_id
      and a.is_active = true
  ) then
    raise exception using errcode = 'P0001', message = 'FIELD_ACCOUNT_FORBIDDEN';
  end if;

  select * into v_order
  from public.driver_orders
  where id = p_order_id and restaurant_id = p_restaurant_id
  for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'ORDER_NOT_FOUND';
  end if;
  if v_order.status = 'cancelled' or v_order.dispatch_state = 'cancelled' then
    raise exception using errcode = 'P0001', message = 'FIELD_CANCEL_NOT_ALLOWED';
  end if;

  select * into v_progress
  from public.field_order_progress
  where order_id = p_order_id and restaurant_id = p_restaurant_id
  for update;

  select * into v_existing
  from public.command_receipts
  where restaurant_id = p_restaurant_id
    and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.command_type <> 'field.driver_return_arrived'
      or v_existing.aggregate_id <> p_order_id then
      raise exception using errcode = 'P0001', message = 'IDEMPOTENCY_KEY_REUSED';
    end if;
    if v_existing.status = 'completed' then
      return v_existing.response || jsonb_build_object('replayed', true);
    end if;
    raise exception using errcode = 'P0001', message = 'COMMAND_IN_PROGRESS';
  end if;

  -- Who takes each specialist home: the same rule as returnRideOf in
  -- src/lib/return-pickup.ts.
  v_first_driver := coalesce(
    v_order.return_driver_id,
    case when v_order.trip_type = 'round_trip' then v_order.driver_id end
  );
  v_second_driver := coalesce(v_order.second_return_driver_id, v_first_driver);
  v_first := v_order.specialist_id is not null
    and v_first_driver = p_driver_id
    and v_progress.driver_return_arrived_at is null;
  v_second := v_order.second_specialist_id is not null
    and v_second_driver = p_driver_id
    and v_progress.second_driver_return_arrived_at is null;

  -- The 180 minutes mirror RETURN_PICKUP_WINDOW_MINUTES; twelve hours bounds a
  -- service whose end was never tapped.
  if not (v_first or v_second)
    or v_progress.service_started_at is null
    or now() > coalesce(
      v_progress.completed_at + interval '180 minutes',
      v_progress.service_started_at + interval '12 hours'
    ) then
    raise exception using errcode = 'P0001', message = 'FIELD_ACTION_OUT_OF_SEQUENCE';
  end if;

  insert into public.command_receipts (
    restaurant_id, idempotency_key, command_type, aggregate_type,
    aggregate_id, actor_user_id, actor_field_staff_account_id
  ) values (
    p_restaurant_id, p_idempotency_key, 'field.driver_return_arrived',
    'driver_order', p_order_id, p_actor_user_id, p_field_staff_account_id
  );

  -- Only the stamps: version, activity and reminders stay as they are.
  update public.field_order_progress
  set driver_return_arrived_at = case
        when v_first then now() else driver_return_arrived_at end,
      second_driver_return_arrived_at = case
        when v_second then now() else second_driver_return_arrived_at end
  where order_id = p_order_id and restaurant_id = p_restaurant_id
  returning * into v_progress;

  insert into public.operation_events (
    restaurant_id, aggregate_type, aggregate_id, event_type, actor_type,
    actor_role, actor_user_id, actor_field_staff_account_id, idempotency_key, payload
  ) values (
    p_restaurant_id, 'driver_order', p_order_id, 'field.driver_return_arrived',
    'field_staff', 'driver', p_actor_user_id, p_field_staff_account_id,
    p_idempotency_key,
    jsonb_build_object(
      'role', 'driver',
      'rosterId', p_driver_id,
      'first', v_first,
      'second', v_second,
      'version', v_progress.version
    )
  );

  v_response := jsonb_build_object(
    'progress', to_jsonb(v_progress),
    'replayed', false
  );
  update public.command_receipts
  set status = 'completed', response = v_response
  where restaurant_id = p_restaurant_id and idempotency_key = p_idempotency_key;

  return v_response;
end;
$$;

revoke all on function public.kiara_command_driver_return_arrived(
  uuid, uuid, uuid, uuid, uuid, uuid
) from public, anon, authenticated;
grant execute on function public.kiara_command_driver_return_arrived(
  uuid, uuid, uuid, uuid, uuid, uuid
) to service_role;
