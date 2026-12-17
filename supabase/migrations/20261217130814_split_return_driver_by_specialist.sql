-- A shared outbound trip can carry two specialists while their return trips
-- split. The primary specialist keeps the existing trip_type/return_driver_id
-- assignment; this column is an override for the second specialist only.
-- Null deliberately means "same return driver as the primary specialist" so
-- every existing two-specialist order keeps its current behaviour.
alter table public.driver_orders
  add column if not exists second_return_driver_id uuid
    references public.drivers(id) on delete set null,
  add column if not exists second_return_price numeric(10,2);

alter table public.driver_orders
  drop constraint if exists driver_orders_second_return_driver_shape_check;
alter table public.driver_orders
  add constraint driver_orders_second_return_driver_shape_check check (
    (second_return_driver_id is null or second_specialist_id is not null)
    and (second_return_price is null or second_return_driver_id is not null)
    and (second_return_price is null or second_return_price >= 0)
    and (
      second_return_driver_id is null
      or second_return_driver_id is distinct from coalesce(
        return_driver_id,
        case when trip_type = 'round_trip' then driver_id end
      )
    )
  );

create index if not exists driver_orders_second_return_driver_schedule_idx
  on public.driver_orders (restaurant_id, second_return_driver_id, arrival_at)
  where second_return_driver_id is not null;

-- Price the extra return car at one leg of the district fare. The outbound
-- driver's price remains a full fare when they still return the primary
-- specialist, which is the accounting case this migration fixes.
create or replace function kiara_private.apply_district_trip_cost()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_fare numeric(10,2);
  v_leg numeric(10,2);
  v_reprice_outbound boolean;
begin
  v_reprice_outbound := tg_op = 'INSERT'
    or new.district_id is distinct from old.district_id
    or new.trip_type is distinct from old.trip_type;

  if new.district_id is null then
    if tg_op = 'UPDATE' and old.district_id is not null then
      new.price := null;
      new.return_price := null;
      new.second_return_price := null;
    end if;
    return new;
  end if;

  if not v_reprice_outbound
    and new.return_driver_id is not distinct from old.return_driver_id
    and new.second_return_driver_id is not distinct from old.second_return_driver_id then
    return new;
  end if;

  select trip_price into v_fare
  from public.districts
  where id = new.district_id and restaurant_id = new.restaurant_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'DISTRICT_NOT_AVAILABLE';
  end if;
  v_leg := round(v_fare / 2, 2);

  if v_reprice_outbound then
    new.price := case when new.trip_type = 'round_trip' then v_fare else v_leg end;
  end if;
  new.return_price := case when new.return_driver_id is null then null else v_leg end;
  new.second_return_price := case
    when new.second_return_driver_id is null then null else v_leg
  end;
  return new;
end;
$$;

drop trigger if exists driver_orders_district_trip_cost on public.driver_orders;
create trigger driver_orders_district_trip_cost
  before insert or update of district_id, return_driver_id,
    second_return_driver_id, trip_type on public.driver_orders
  for each row execute function kiara_private.apply_district_trip_cost();

-- Extend the audited optimistic update command with the second specialist's
-- independent return assignment and fare.
do $migration$
declare
  v_oid oid;
  v_before text;
  v_after text;
begin
  select p.oid into v_oid
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'kiara_command_update_driver_order';
  if v_oid is null then raise exception 'kiara_command_update_driver_order was not found'; end if;
  v_before := pg_get_functiondef(v_oid);
  if position('secondReturnDriverId' in v_before) > 0 then return; end if;

  v_after := replace(
    v_before,
    $old$'districtId', 'secondSpecialistId'$old$,
    $new$'districtId', 'secondSpecialistId', 'secondReturnDriverId', 'secondReturnPrice'$new$
  );
  if v_after = v_before then raise exception 'order patch allow-list was not found'; end if;

  v_before := v_after;
  v_after := replace(
    v_before,
    $old$if (p_patch ? 'price' or p_patch ? 'returnPrice') and p_actor_role <> 'admin' then$old$,
    $new$if (p_patch ? 'price' or p_patch ? 'returnPrice' or p_patch ? 'secondReturnPrice') and p_actor_role <> 'admin' then$new$
  );
  if v_after = v_before then raise exception 'order price guard was not found'; end if;

  v_before := v_after;
  v_after := replace(
    v_before,
    $old$  insert into public.command_receipts ($old$,
    $new$  if p_patch ? 'secondReturnDriverId'
    and nullif(p_patch->>'secondReturnDriverId', '') is not null
    and not exists (
      select 1 from public.drivers
      where id = (p_patch->>'secondReturnDriverId')::uuid
        and restaurant_id = p_restaurant_id
        and is_active = true
    ) then
    raise exception using errcode = 'P0001', message = 'SECOND_RETURN_DRIVER_NOT_AVAILABLE';
  end if;
  if p_patch ? 'secondReturnDriverId'
    and nullif(p_patch->>'secondReturnDriverId', '') is not null
    and (case when p_patch ? 'secondSpecialistId'
      then nullif(p_patch->>'secondSpecialistId', '')::uuid
      else v_order.second_specialist_id end) is null then
    raise exception using errcode = 'P0001', message = 'SECOND_RETURN_DRIVER_NEEDS_SPECIALIST';
  end if;
  if p_patch ? 'secondReturnPrice'
    and nullif(p_patch->>'secondReturnPrice', '') is not null
    and (p_patch->>'secondReturnPrice')::numeric < 0 then
    raise exception using errcode = 'P0001', message = 'ORDER_SECOND_RETURN_PRICE_INVALID';
  end if;

  insert into public.command_receipts ($new$
  );
  if v_after = v_before then raise exception 'order receipt insertion point was not found'; end if;

  v_before := v_after;
  v_after := replace(
    v_before,
    $old$    door_photo_path = case when p_patch ? 'doorPhotoPath'$old$,
    $new$    second_return_driver_id = case
      when p_patch ? 'secondReturnDriverId'
        then nullif(p_patch->>'secondReturnDriverId', '')::uuid
      when p_patch ? 'secondSpecialistId'
        and nullif(p_patch->>'secondSpecialistId', '') is null then null
      else second_return_driver_id
    end,
    second_return_price = case
      when p_patch ? 'secondReturnPrice'
        then nullif(p_patch->>'secondReturnPrice', '')::numeric
      when (p_patch ? 'secondReturnDriverId'
        and nullif(p_patch->>'secondReturnDriverId', '') is null)
        or (p_patch ? 'secondSpecialistId'
          and nullif(p_patch->>'secondSpecialistId', '') is null) then null
      else second_return_price
    end,
    door_photo_path = case when p_patch ? 'doorPhotoPath'$new$
  );
  if v_after = v_before then raise exception 'second return update point was not found'; end if;

  execute v_after;
end;
$migration$;

-- The additional return driver must be able to open the field order and close
-- the shared visit's return step. The progress table still has one completion
-- timestamp because both specialists leave the same visit; either assigned
-- return driver can confirm that the return phase finished.
do $migration$
declare
  v_oid oid;
  v_before text;
  v_after text;
begin
  select p.oid into v_oid
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and p.proname = 'kiara_command_field_order_step'
    and pg_get_function_identity_arguments(p.oid) like
      'p_restaurant_id uuid, p_order_id uuid, p_expected_version bigint%';
  if v_oid is null then raise exception 'kiara_command_field_order_step was not found'; end if;
  v_before := pg_get_functiondef(v_oid);
  if position('v_order.second_return_driver_id' in v_before) > 0 then return; end if;

  v_after := replace(
    v_before,
    $old$and v_order.return_driver_id is distinct from p_roster_id)$old$,
    $new$and v_order.return_driver_id is distinct from p_roster_id
      and v_order.second_return_driver_id is distinct from p_roster_id)$new$
  );
  if v_after = v_before then raise exception 'field order return-driver access guard was not found'; end if;

  v_before := v_after;
  v_after := replace(
    v_before,
    $old$) is distinct from p_roster_id then
    raise exception using errcode = 'P0001', message = 'FIELD_ACTION_FORBIDDEN';
  end if;

  if (p_action in ('confirm_ride'$old$,
    $new$) is distinct from p_roster_id
    and v_order.second_return_driver_id is distinct from p_roster_id then
    raise exception using errcode = 'P0001', message = 'FIELD_ACTION_FORBIDDEN';
  end if;

  if (p_action in ('confirm_ride'$new$
  );
  if v_after = v_before then raise exception 'field return ownership guard was not found'; end if;

  execute v_after;
end;
$migration$;
