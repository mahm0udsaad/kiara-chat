-- «لقد ركبت مع السواق»: the specialist's last tap, once she is in the car that
-- takes her home. The gap from the end of the service to this tap is how long
-- she waited for the return driver.
--
-- Deliberately outside the step chain. The visit is complete when the service
-- is, the driver closes his own trip, and reports keep reading the stamps they
-- always did; this tap is extra evidence that nothing waits for. So it has its
-- own command: kiara_command_field_order_step is not touched, and the tap
-- neither checks nor bumps the progress version, which means it can never turn
-- a driver's «إنهاء الرحلة والعودة» into a version conflict, or the reverse.
--
-- Two specialists can go home with different drivers, so each has her own stamp.
alter table public.field_order_progress
  add column if not exists specialist_return_pickup_at timestamptz,
  add column if not exists second_specialist_return_pickup_at timestamptz;

alter table public.field_order_progress
  drop constraint if exists field_order_progress_return_pickup_check;
alter table public.field_order_progress
  add constraint field_order_progress_return_pickup_check check (
    (specialist_return_pickup_at is null and second_specialist_return_pickup_at is null)
    or completed_at is not null
  );

-- How long she may wait before the return driver counts as late. Null means no
-- limit has been set: the report then shows the waits without calling any late.
alter table public.punctuality_settings
  add column if not exists return_wait_minutes smallint;
alter table public.punctuality_settings
  drop constraint if exists punctuality_settings_return_wait_check;
alter table public.punctuality_settings
  add constraint punctuality_settings_return_wait_check check (
    return_wait_minutes is null or return_wait_minutes between 0 and 180
  );

create or replace function public.kiara_command_confirm_return_pickup(
  p_restaurant_id uuid,
  p_order_id uuid,
  p_idempotency_key uuid,
  p_actor_user_id uuid,
  p_field_staff_account_id uuid,
  p_specialist_id uuid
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
  v_is_second boolean;
  v_return_driver_id uuid;
begin
  if not exists (
    select 1
    from public.field_staff_accounts a
    where a.id = p_field_staff_account_id
      and a.auth_user_id = p_actor_user_id
      and a.restaurant_id = p_restaurant_id
      and a.role = 'specialist'
      and a.specialist_id = p_specialist_id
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
  if v_order.specialist_id is distinct from p_specialist_id
    and v_order.second_specialist_id is distinct from p_specialist_id then
    raise exception using errcode = 'P0001', message = 'FIELD_ORDER_FORBIDDEN';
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
    if v_existing.command_type <> 'field.confirm_return_pickup'
      or v_existing.aggregate_id <> p_order_id then
      raise exception using errcode = 'P0001', message = 'IDEMPOTENCY_KEY_REUSED';
    end if;
    if v_existing.status = 'completed' then
      return v_existing.response || jsonb_build_object('replayed', true);
    end if;
    raise exception using errcode = 'P0001', message = 'COMMAND_IN_PROGRESS';
  end if;

  -- Whoever takes THIS specialist home. A one-way visit with no return driver
  -- has nobody to wait for, so it has no such step.
  v_is_second := v_order.specialist_id is distinct from p_specialist_id;
  v_return_driver_id := coalesce(
    case when v_is_second then v_order.second_return_driver_id end,
    v_order.return_driver_id,
    case when v_order.trip_type = 'round_trip' then v_order.driver_id end
  );
  -- The 180 minutes mirror RETURN_PICKUP_WINDOW_MINUTES in
  -- src/lib/return-pickup.ts: a tap hours later was forgotten, and recording it
  -- would accuse the driver of a wait that never happened.
  if v_return_driver_id is null
    or v_progress.completed_at is null
    or now() > v_progress.completed_at + interval '180 minutes'
    or (case when v_is_second
      then v_progress.second_specialist_return_pickup_at
      else v_progress.specialist_return_pickup_at end) is not null then
    raise exception using errcode = 'P0001', message = 'FIELD_ACTION_OUT_OF_SEQUENCE';
  end if;

  insert into public.command_receipts (
    restaurant_id, idempotency_key, command_type, aggregate_type,
    aggregate_id, actor_user_id, actor_field_staff_account_id
  ) values (
    p_restaurant_id, p_idempotency_key, 'field.confirm_return_pickup',
    'driver_order', p_order_id, p_actor_user_id, p_field_staff_account_id
  );

  -- Only the stamp. last_activity_at, last_reminder_at and version stay as they
  -- are so the driver's own closing step and its reminders run unchanged.
  update public.field_order_progress
  set specialist_return_pickup_at = case
        when v_is_second then specialist_return_pickup_at else now() end,
      second_specialist_return_pickup_at = case
        when v_is_second then now() else second_specialist_return_pickup_at end
  where order_id = p_order_id and restaurant_id = p_restaurant_id
  returning * into v_progress;

  insert into public.operation_events (
    restaurant_id, aggregate_type, aggregate_id, event_type, actor_type,
    actor_role, actor_user_id, actor_field_staff_account_id, idempotency_key, payload
  ) values (
    p_restaurant_id, 'driver_order', p_order_id, 'field.confirm_return_pickup',
    'field_staff', 'specialist', p_actor_user_id, p_field_staff_account_id,
    p_idempotency_key,
    jsonb_build_object(
      'role', 'specialist',
      'rosterId', p_specialist_id,
      'returnDriverId', v_return_driver_id,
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

revoke all on function public.kiara_command_confirm_return_pickup(
  uuid, uuid, uuid, uuid, uuid, uuid
) from public, anon, authenticated;
grant execute on function public.kiara_command_confirm_return_pickup(
  uuid, uuid, uuid, uuid, uuid, uuid
) to service_role;
