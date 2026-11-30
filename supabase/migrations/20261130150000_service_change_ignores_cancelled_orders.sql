-- A cancelled order no longer blocks extending the visit before it.
--
-- Two customers in one house are two Rekaz bookings but one driver trip. Staff
-- cancel the second order and add its services to the first visit. The
-- cancelled order keeps its specialist, driver and time, so the addition still
-- failed with SCHEDULE_CONFLICT. The preview in
-- `src/lib/order-service-changes.ts` applies the same rule.
--
-- Patches the live definition and stops if the check is not the expected one.
-- Safe to re-run. `create or replace` keeps the existing grants.
do $migration$
declare
  v_oid constant regprocedure :=
    'public.kiara_approve_service_change(uuid,uuid,uuid,uuid,uuid,text,text,text)'::regprocedure;
  v_before text := pg_get_functiondef(v_oid);
  v_after text;
begin
  if position('other.status <> ''cancelled''' in v_before) > 0 then
    return;
  end if;

  v_after := replace(
    v_before,
    'other.id<>o.id',
    'other.id<>o.id and other.status <> ''cancelled'''
  );
  if v_after = v_before then
    raise exception 'service change schedule check was not found';
  end if;

  execute v_after;
end;
$migration$;
