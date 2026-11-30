-- Another customer's booking in the same house joins a visit already under way.
--
-- It is two bookings but one driver trip. The second order ("guest") stays live
-- and pending, pointing at the visit that carries it ("host"). Staying live
-- matters: the calendar and the open-order lookups keep finding it, so nobody
-- raises it again, and the reports keep its revenue. It has no driver or fare
-- and cannot be dispatched. Its services move to the host, so they show in the
-- specialist's app. Cancelling the host hands them back.
set lock_timeout = '5s';

alter table public.driver_orders
  add column if not exists merged_into_order_id uuid
    references public.driver_orders(id) on delete set null;
create index if not exists driver_orders_merged_into_idx
  on public.driver_orders(merged_into_order_id)
  where merged_into_order_id is not null;

-- Which order a moved service came from, so it can go back.
alter table public.order_visit_services
  add column if not exists merged_from_order_id uuid
    references public.driver_orders(id) on delete set null;

-- Staff read this message as it is, so it is in Arabic.
create or replace function public.kiara_guard_merged_order() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  raise exception using errcode = 'P0001',
    message = 'هذا الحجز مضموم لزيارة أخرى في نفس البيت، ولا يُرسل أو يُلغى أو يُسعّر وحده.';
end $$;
revoke all on function public.kiara_guard_merged_order() from public, anon, authenticated;
grant execute on function public.kiara_guard_merged_order() to service_role;

drop trigger if exists guard_merged_order on public.driver_orders;
create trigger guard_merged_order
  before update on public.driver_orders
  for each row
  when (old.merged_into_order_id is not null and new.merged_into_order_id is not null
    and (old.status, old.dispatch_state, old.specialist_id, old.second_specialist_id,
         old.driver_id, old.return_driver_id, old.district_id, old.price, old.return_price)
      is distinct from
        (new.status, new.dispatch_state, new.specialist_id, new.second_specialist_id,
         new.driver_id, new.return_driver_id, new.district_id, new.price, new.return_price))
  execute function public.kiara_guard_merged_order();

create or replace function public.kiara_release_merged_orders() returns trigger
language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  if not exists (select 1 from public.driver_orders where merged_into_order_id = new.id) then
    return null;
  end if;
  update public.order_visit_services
     set order_id = merged_from_order_id, merged_from_order_id = null, assigned_specialist_id = null
   where order_id = new.id and merged_from_order_id is not null;
  update public.driver_orders
     set merged_into_order_id = null, version = version + 1, updated_at = now()
   where merged_into_order_id = new.id;
  return null;
end $$;
revoke all on function public.kiara_release_merged_orders() from public, anon, authenticated;
grant execute on function public.kiara_release_merged_orders() to service_role;

drop trigger if exists release_merged_orders on public.driver_orders;
create trigger release_merged_orders
  after update of status on public.driver_orders
  for each row
  when (new.status = 'cancelled' and old.status is distinct from new.status)
  execute function public.kiara_release_merged_orders();

-- Teach the approval to merge. Patches the live definition and stops if any
-- part is not the expected one. Safe to re-run.
do $migration$
declare
  v_oid constant regprocedure :=
    'public.kiara_approve_service_change(uuid,uuid,uuid,uuid,uuid,text,text,text)'::regprocedure;
  v_before text := pg_get_functiondef(v_oid);
  v_after text;
begin
  if position('mergeOrderId' in v_before) > 0 then
    return;
  end if;

  v_after := replace(v_before,
    '  new_duration integer;',
    '  new_duration integer;
  g public.driver_orders%rowtype;');
  if v_after = v_before then raise exception 'declaration point was not found'; end if;

  -- Rekaz bookings are often closed before the work is finished, so "Done" does
  -- not stop a merge. The guest order's own state is checked below.
  v_before := v_after;
  v_after := replace(v_before,
    'r.status in (''Cancelled'',''Done'')',
    'r.status = ''Cancelled'' or (r.status = ''Done'' and v.payload->>''mergeOrderId'' is null)');
  if v_after = v_before then raise exception 'Rekaz status check was not found'; end if;

  v_before := v_after;
  v_after := replace(v_before,
    '  if exists(select 1 from public.driver_orders other',
    '  if v.payload->>''mergeOrderId'' is not null then
    -- Host first, then guest. A guest is pending and a host is sent, so two
    -- approvals can never wait on each other.
    select * into g from public.driver_orders
      where restaurant_id=p_restaurant_id and id=(v.payload->>''mergeOrderId'')::uuid for update;
    if not found or g.id=o.id or o.merged_into_order_id is not null
      or g.version <> (v.payload->>''mergeVersion'')::bigint
      or g.status <> ''pending'' or g.sent_at is not null
      or g.dispatch_state not in (''idle'',''failed'')
      or g.merged_into_order_id is not null
      or g.specialist_id is distinct from o.specialist_id
      or g.second_specialist_id is not null
      or (select coalesce(sum(minutes),0) from public.order_visit_services where order_id=g.id)
        <> (v.payload->>''minutes'')::integer then
      raise exception ''MERGE_CONFLICT'';
    end if;
  end if;
  if exists(select 1 from public.driver_orders other');
  if v_after = v_before then raise exception 'merge check point was not found'; end if;

  v_before := v_after;
  v_after := replace(v_before,
    'other.status <> ''cancelled''',
    'other.status <> ''cancelled''
    and other.merged_into_order_id is null and other.id is distinct from g.id');
  if v_after = v_before then raise exception 'schedule check was not found'; end if;

  v_before := v_after;
  v_after := replace(v_before,
    '  if service_id is null then',
    '  if g.id is not null then
    update public.order_visit_services
       set order_id=o.id, merged_from_order_id=g.id, assigned_specialist_id=null
     where order_id=g.id;
    update public.driver_orders
       set merged_into_order_id=o.id, driver_id=null, return_driver_id=null,
         district_id=null, price=null, return_price=null,
         version=version+1, updated_at=now(), updated_by=p_actor_team_member_id
     where id=g.id;
    insert into public.operation_events(restaurant_id,aggregate_type,aggregate_id,event_type,actor_type,actor_role,actor_user_id,actor_team_member_id,payload)
    values(p_restaurant_id,''driver_order'',g.id,''order.merged_into_visit'',case when p_actor_team_member_id is null then ''owner'' else ''team_member'' end,
      p_actor_role,p_actor_user_id,p_actor_team_member_id,jsonb_build_object(''hostOrderId'',o.id,''previewId'',v.id));
  elsif service_id is null then');
  if v_after = v_before then raise exception 'service write point was not found'; end if;

  execute v_after;
end;
$migration$;
